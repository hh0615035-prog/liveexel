// Test support only (excluded from the build): an in-memory WorkbookStore with the same rules as
// the server-core repositories (workspace ownership, admin-only writes, soft delete, optimistic
// concurrency, values versions and the run state of live cells, Idempotency-Keys per user and
// workspace), members' open drafts and the operations log (P41), which db.integration.test.ts
// checks against PostgreSQL. Membership and blocking are left to the session guard here. Worker
// runs (failure counts) are not simulated.
import {
  CellErrorCode,
  maxChangesPerDraft,
  type Branch,
  type Change,
  type CellId,
  type CellValue,
  type IdempotencyKey,
  type OperationLogEntry,
  type ServerCellState,
  type Workbook,
  type WorkbookId,
} from '@livetables/contracts';
import {
  ADMIN_ROLES,
  DRAFT_ROLES,
  hasRole,
  type Actor,
  type CellRunUpdate,
  type WorkbookSummary,
} from '@livetables/server-core';
import type { WorkbookStore } from '../workbooks/store.js';

/** The run state of one live cell, as cell_schemas keeps it. */
export interface StoredCellState {
  /** The values version when its value or errors last changed. */
  version: number;
  errors: readonly string[];
  runRequested: boolean;
}

export interface StoredWorkbook {
  workbook: Workbook;
  deleted: boolean;
  updatedAt: Date;
  valuesVersion: number;
  cells: Map<CellId, StoredCellState>;
}

const valueKeys = (workbook: Workbook | null): Map<CellId, string> => {
  const values = new Map<CellId, string>();
  for (const table of workbook?.tables ?? []) {
    for (const cell of table.cells) values.set(cell.id, JSON.stringify(cell.value));
  }
  return values;
};

/**
 * Records a save's value changes and run updates like the repository does. Returns the values
 * version after it: one more when a value or a live cell's errors changed.
 */
const recordValues = (
  stored: StoredWorkbook,
  previous: Workbook | null,
  next: Workbook,
  updates: readonly CellRunUpdate[],
): number => {
  const newVersion = stored.valuesVersion + 1;
  const before = valueKeys(previous);
  let anyValue = false;
  let bumped = false;
  const live = new Set<CellId>();
  for (const table of next.tables) {
    for (const cell of table.cells) {
      const changed = before.get(cell.id) !== JSON.stringify(cell.value);
      if (changed) anyValue = true;
      if (cell.schema === undefined) {
        stored.cells.delete(cell.id);
        continue;
      }
      live.add(cell.id);
      const state = stored.cells.get(cell.id) ?? { version: 0, errors: [], runRequested: false };
      if (changed) {
        state.version = newVersion;
        bumped = true;
      }
      stored.cells.set(cell.id, state);
    }
  }
  for (const id of [...stored.cells.keys()]) if (!live.has(id)) stored.cells.delete(id);
  for (const update of updates) {
    const state = stored.cells.get(update.cellId);
    if (state === undefined) continue;
    if (update.errors !== undefined) {
      const errors = [...new Set(update.errors)].sort();
      if (JSON.stringify(errors) !== JSON.stringify(state.errors)) {
        state.errors = errors;
        state.version = newVersion;
        bumped = true;
      }
    }
    if (update.requestRun === true) state.runRequested = true;
    else if (update.run !== undefined) state.runRequested = false;
  }
  if (anyValue || bumped) stored.valuesVersion = newVersion;
  return stored.valuesVersion;
};

export interface StoredKey {
  readonly hash: string;
  response: { readonly status: number; readonly body: unknown } | null;
}

/** A member's open draft of a workbook. */
export interface StoredDraft {
  branch: Branch;
  changes: Change[];
}

export const createMemoryWorkbookStore = (now: () => number) => {
  const workbooks = new Map<WorkbookId, StoredWorkbook>();
  const keys = new Map<string, StoredKey>();
  /** Open drafts by workspace, workbook and author. */
  const drafts = new Map<string, StoredDraft>();
  /** The operations log, in the order the saves happened. */
  const log: OperationLogEntry[] = [];
  /**
   * Run inside every save before the revision check, and inside every draft append before its
   * checks (to simulate concurrent writers).
   */
  const hooks: { beforeSave: (() => void) | null; beforeAppend: (() => void) | null } = {
    beforeSave: null,
    beforeAppend: null,
  };
  const draftKey = (actor: Actor, id: WorkbookId) =>
    `${actor.workspaceId}\u0000${id}\u0000${actor.userId}`;

  const visible = (actor: Actor, id: WorkbookId): StoredWorkbook | undefined => {
    const stored = workbooks.get(id);
    return stored !== undefined &&
      !stored.deleted &&
      stored.workbook.workspaceId === actor.workspaceId
      ? stored
      : undefined;
  };
  const keyOf = (actor: Actor, key: IdempotencyKey) =>
    `${actor.workspaceId}\u0000${actor.userId}\u0000${key}`;

  const store: WorkbookStore = {
    listWorkbooks: (actor) => {
      const list: WorkbookSummary[] = [...workbooks.values()]
        .filter((s) => !s.deleted && s.workbook.workspaceId === actor.workspaceId)
        .map((s) => ({
          id: s.workbook.id,
          name: s.workbook.name,
          revision: s.workbook.revision,
          updatedAt: s.updatedAt,
        }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      return Promise.resolve(list);
    },

    createWorkbook: (actor, workbook, cells = []) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      if (workbooks.has(workbook.id)) return Promise.resolve({ status: 'id_taken' });
      const stored: StoredWorkbook = {
        workbook: structuredClone({ ...workbook, workspaceId: actor.workspaceId }),
        deleted: false,
        updatedAt: new Date(now()),
        valuesVersion: 0,
        cells: new Map(),
      };
      recordValues(stored, null, workbook, cells);
      workbooks.set(workbook.id, stored);
      return Promise.resolve({
        status: 'created',
        written: { header: true, tables: workbook.tables.length, chunks: 0, schemas: 0 },
      });
    },

    loadWorkbook: (actor, id) => {
      const stored = visible(actor, id);
      return Promise.resolve(stored === undefined ? null : structuredClone(stored.workbook));
    },

    loadWorkbookState: (actor, id) => {
      const stored = visible(actor, id);
      return Promise.resolve(
        stored === undefined
          ? null
          : { workbook: structuredClone(stored.workbook), valuesVersion: stored.valuesVersion },
      );
    },

    loadWorkbookValues: (actor, id, since) => {
      const stored = visible(actor, id);
      if (stored === undefined) return Promise.resolve(null);
      const values = new Map<CellId, CellValue>();
      for (const table of stored.workbook.tables) {
        for (const cell of table.cells) values.set(cell.id, cell.value);
      }
      const cells: ServerCellState[] = [];
      for (const [cellId, state] of stored.cells) {
        const value = values.get(cellId);
        if (state.version <= since || value === undefined) continue;
        cells.push({
          cellId,
          value: structuredClone(value),
          errors: state.errors.map((code) => CellErrorCode.parse(code)),
          unavailableSince: null,
        });
      }
      cells.sort((a, b) => (a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : 0));
      return Promise.resolve({
        valuesVersion: stored.valuesVersion,
        revision: stored.workbook.revision,
        cells,
      });
    },

    saveWorkbookParts: (actor, previous, next, options = {}) => {
      const operations = options.operations ?? [];
      if (operations.length > 0 && next.revision !== previous.revision + 1) {
        throw new RangeError('logged operations need a new revision');
      }
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      hooks.beforeSave?.();
      const stored = visible(actor, next.id);
      if (stored === undefined) return Promise.resolve({ status: 'not_found' });
      if (stored.workbook.revision !== previous.revision) {
        return Promise.resolve({ status: 'conflict', revision: stored.workbook.revision });
      }
      if (options.valuesVersion !== undefined && options.valuesVersion !== stored.valuesVersion) {
        return Promise.resolve({ status: 'values_changed', valuesVersion: stored.valuesVersion });
      }
      stored.workbook = structuredClone({ ...next, workspaceId: actor.workspaceId });
      stored.updatedAt = new Date(now());
      const valuesVersion = recordValues(stored, previous, next, options.cells ?? []);
      const appliedAt = new Date(now()).toISOString();
      operations.forEach((operation, seq) => {
        log.push({
          workbookId: next.id,
          revision: next.revision,
          seq,
          operation: structuredClone(operation),
          authorId: actor.userId,
          appliedAt,
        });
      });
      return Promise.resolve({
        status: 'saved',
        revision: next.revision,
        valuesVersion,
        written: { header: true, tables: next.tables.length, chunks: 0, schemas: 0 },
      });
    },

    deleteWorkbook: (actor, id) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      const stored = visible(actor, id);
      if (stored === undefined) return Promise.resolve({ status: 'not_found' });
      stored.deleted = true;
      return Promise.resolve({ status: 'deleted' });
    },

    loadOpenDraft: (actor, id) => {
      if (visible(actor, id) === undefined) return Promise.resolve(null);
      const draft = drafts.get(draftKey(actor, id));
      return Promise.resolve(draft === undefined ? null : structuredClone(draft));
    },

    appendDraftChanges: (actor, id, input) => {
      if (!hasRole(actor, DRAFT_ROLES)) return Promise.resolve({ status: 'forbidden' });
      if (input.operations.length === 0) throw new RangeError('a draft append needs operations');
      hooks.beforeAppend?.();
      const stored = visible(actor, id);
      if (stored === undefined) return Promise.resolve({ status: 'not_found' });
      const revision = stored.workbook.revision;
      if (revision !== input.baseRevision) return Promise.resolve({ status: 'conflict', revision });
      const at = new Date(now()).toISOString();
      const key = draftKey(actor, id);
      const draft: StoredDraft = drafts.get(key) ?? {
        branch: {
          id: input.newBranchId,
          workbookId: id,
          authorId: actor.userId,
          baseRevision: revision,
          status: 'open',
          createdAt: at,
          updatedAt: at,
        },
        changes: [],
      };
      const count = draft.changes.length;
      if (count !== input.expectedChanges) {
        return Promise.resolve({ status: 'draft_changed', changes: count });
      }
      if (count + input.operations.length > maxChangesPerDraft) {
        return Promise.resolve({ status: 'too_many', max: maxChangesPerDraft });
      }
      input.operations.forEach((operation, index) => {
        draft.changes.push({
          branchId: draft.branch.id,
          seq: count + index + 1,
          operation: structuredClone(operation),
          authorId: actor.userId,
          baseRevision: revision,
          createdAt: at,
        });
      });
      draft.branch.updatedAt = at;
      drafts.set(key, draft);
      return Promise.resolve({
        status: 'appended',
        branch: structuredClone(draft.branch),
        changes: draft.changes.length,
      });
    },

    claimIdempotencyKey: (actor, key, requestHash) => {
      const id = keyOf(actor, key);
      const found = keys.get(id);
      if (found === undefined) {
        keys.set(id, { hash: requestHash, response: null });
        return Promise.resolve({ status: 'claimed' });
      }
      if (found.hash !== requestHash) return Promise.resolve({ status: 'mismatch' });
      if (found.response === null) return Promise.resolve({ status: 'in_progress' });
      return Promise.resolve({
        status: 'completed',
        responseStatus: found.response.status,
        body: structuredClone(found.response.body),
      });
    },

    completeIdempotencyKey: (actor, key, response) => {
      const found = keys.get(keyOf(actor, key));
      if (found?.response !== null) return Promise.resolve(false);
      found.response = { status: response.status, body: structuredClone(response.body) };
      return Promise.resolve(true);
    },

    releaseIdempotencyKey: (actor, key) => {
      const id = keyOf(actor, key);
      if (keys.get(id)?.response !== null) return Promise.resolve(false);
      keys.delete(id);
      return Promise.resolve(true);
    },
  };

  return {
    store,
    hooks,
    /** The stored workbook as it is, deleted or not (for assertions). */
    peek: (id: WorkbookId) => workbooks.get(id),
    /** Open drafts by "workspace\u0000workbook\u0000author" (for assertions). */
    drafts,
    /** The operations log (for assertions). */
    log,
  };
};
