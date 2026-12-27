// Test support only (excluded from the build): an in-memory WorkbookStore with the same rules as
// the server-core repositories (workspace ownership, admin-only writes, soft delete, optimistic
// concurrency, values versions and the run state of live cells, Idempotency-Keys per user and
// workspace), members' drafts and the operations log (P41), the approval flow (P43), snapshots,
// rollbacks, the change history and cell history (P44), which db.integration.test.ts
// checks against PostgreSQL. Membership and blocking are left to the session guard here. Worker
// runs (failure counts) are not simulated.
import {
  CellErrorCode,
  OPERATION_KINDS,
  maxChangesPerDraft,
  maxDraftsListed,
  maxHistoryRevisionsListed,
  maxLogEntriesPerPage,
  maxMergeLogEntries,
  maxRollbackLogEntries,
  maxSnapshotsPerWorkbook,
  type Branch,
  type BranchId,
  type Change,
  type CellId,
  type CellValue,
  type DraftSummary,
  type IdempotencyKey,
  type OperationLogEntry,
  type RevisionSummary,
  type ServerCellState,
  type Snapshot,
  type TableId,
  type UserId,
  type Workbook,
  type WorkbookId,
} from '@livetables/contracts';
import {
  ADMIN_ROLES,
  DRAFT_ROLES,
  WRITER_ROLES,
  hasRole,
  type Actor,
  type CellRunUpdate,
  type HistoryEntry,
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

/** A draft once submitted (P43): waiting for review, or decided. */
export interface StoredReview extends StoredDraft {
  workspaceId: Actor['workspaceId'];
  name: string;
  submittedAt: string;
  decidedAt: string | null;
  note: string | null;
  mergedRevision: number | null;
}

export const createMemoryWorkbookStore = (now: () => number) => {
  const workbooks = new Map<WorkbookId, StoredWorkbook>();
  const keys = new Map<string, StoredKey>();
  /** Open drafts by workspace, workbook and author. */
  const drafts = new Map<string, StoredDraft>();
  /** Submitted and decided drafts by branch ID (P43). */
  const reviews = new Map<BranchId, StoredReview>();
  /** Display names of users (the users table); a user without one is shown by their ID. */
  const names = new Map<UserId, string>();
  const nameOf = (id: UserId) => names.get(id) ?? id;
  /** The operations log, in the order the saves happened. */
  const log: OperationLogEntry[] = [];
  /** Snapshots (P44), in the order they were taken. */
  const snapshots: (Snapshot & { workspaceId: string })[] = [];
  /** Cell history entries by "workspace\u0000workbook\u0000table\u0000cell", oldest first. */
  const cellHistory = new Map<string, HistoryEntry[]>();
  const historyKey = (workspaceId: string, id: WorkbookId, tableId: TableId, cellId: CellId) =>
    `${workspaceId}\u0000${id}\u0000${tableId}\u0000${cellId}`;
  const snapshotSummary = (snapshot: Snapshot) => ({
    id: snapshot.id,
    workbookId: snapshot.workbookId,
    name: snapshot.name,
    revision: snapshot.revision,
    createdBy: snapshot.createdBy,
    createdByName: snapshot.createdBy === null ? null : nameOf(snapshot.createdBy),
    createdAt: snapshot.createdAt,
  });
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
  const summaryOf = (draft: StoredDraft | StoredReview): DraftSummary => {
    const review = 'submittedAt' in draft ? draft : null;
    return {
      branchId: draft.branch.id,
      workbookId: draft.branch.workbookId,
      name: review?.name ?? null,
      authorId: draft.branch.authorId,
      authorName: nameOf(draft.branch.authorId),
      status: draft.branch.status,
      baseRevision: draft.branch.baseRevision,
      changes: draft.changes.length,
      createdAt: draft.branch.createdAt,
      submittedAt: review?.submittedAt ?? null,
      decidedAt: review?.decidedAt ?? null,
      note: review?.note ?? null,
      mergedRevision: review?.mergedRevision ?? null,
    };
  };
  /** The drafts of a workbook of the actor's workspace once submitted, in submission order. */
  const reviewsOf = (actor: Actor, id: WorkbookId): StoredReview[] =>
    [...reviews.values()]
      .filter((r) => r.workspaceId === actor.workspaceId && r.branch.workbookId === id)
      .sort(
        (a, b) =>
          a.submittedAt.localeCompare(b.submittedAt) || a.branch.id.localeCompare(b.branch.id),
      );
  const submittedOf = (actor: Actor, id: WorkbookId, author: UserId) =>
    reviewsOf(actor, id).find(
      (r) => r.branch.authorId === author && r.branch.status === 'submitted',
    );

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
      const merge = options.merge ?? null;
      if (merge !== null && operations.length === 0) {
        throw new RangeError('a merge logs the operations it applies');
      }
      const rollback = options.rollback ?? null;
      if (rollback !== null && (operations.length === 0 || merge !== null)) {
        throw new RangeError('a rollback logs the operations it applies, and is not a merge');
      }
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      hooks.beforeSave?.();
      let merged: StoredReview | undefined;
      if (merge !== null) {
        merged = reviews.get(merge.branchId);
        if (
          merged?.workspaceId !== actor.workspaceId ||
          merged.branch.workbookId !== next.id ||
          merged.branch.status !== 'submitted'
        ) {
          return Promise.resolve({ status: 'draft_changed' });
        }
      }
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
      const author = merged?.branch.authorId ?? actor.userId;
      operations.forEach((operation, seq) => {
        log.push({
          workbookId: next.id,
          revision: next.revision,
          seq,
          operation: structuredClone(operation),
          authorId: author,
          appliedAt,
          authorName: names.get(author) ?? null,
          branchId: merged?.branch.id ?? null,
          branchName: merged?.name ?? null,
          rollbackRevision: rollback?.revision ?? null,
          rollbackSnapshotId: rollback?.snapshotId ?? null,
          rollbackSnapshotName: rollback?.snapshotName ?? null,
        });
      });
      if (merged !== undefined && merge !== null) {
        merged.branch.status = 'approved';
        merged.branch.updatedAt = appliedAt;
        merged.decidedAt = appliedAt;
        merged.note = merge.note;
        merged.mergedRevision = next.revision;
      }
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

    loadAuthorDrafts: (actor, id) => {
      if (visible(actor, id) === undefined) {
        return Promise.resolve({ submitted: null, open: null });
      }
      const open = drafts.get(draftKey(actor, id));
      const submitted = submittedOf(actor, id, actor.userId);
      return Promise.resolve({
        open: open === undefined ? null : structuredClone(open),
        submitted:
          submitted === undefined
            ? null
            : structuredClone({ branch: submitted.branch, changes: submitted.changes }),
      });
    },

    loadMyDrafts: (actor, id) => {
      if (visible(actor, id) === undefined) return Promise.resolve(null);
      const open = drafts.get(draftKey(actor, id));
      const submitted = submittedOf(actor, id, actor.userId);
      const decided = reviewsOf(actor, id)
        .filter((r) => r.branch.authorId === actor.userId && r.decidedAt !== null)
        .sort((a, b) => (b.decidedAt ?? '').localeCompare(a.decidedAt ?? ''));
      const last = decided[0];
      return Promise.resolve({
        open: open === undefined ? null : summaryOf(open),
        submitted: submitted === undefined ? null : summaryOf(submitted),
        lastDecision: last === undefined ? null : summaryOf(last),
      });
    },

    submitDraft: (actor, id, name) => {
      if (!hasRole(actor, DRAFT_ROLES)) return Promise.resolve({ status: 'forbidden' });
      if (visible(actor, id) === undefined) return Promise.resolve({ status: 'not_found' });
      if (submittedOf(actor, id, actor.userId) !== undefined) {
        return Promise.resolve({ status: 'already_submitted' });
      }
      const key = draftKey(actor, id);
      const open = drafts.get(key);
      if (open === undefined) return Promise.resolve({ status: 'no_draft' });
      const at = new Date(now()).toISOString();
      drafts.delete(key);
      const review: StoredReview = {
        branch: { ...open.branch, status: 'submitted', updatedAt: at },
        changes: open.changes,
        workspaceId: actor.workspaceId,
        name,
        submittedAt: at,
        decidedAt: null,
        note: null,
        mergedRevision: null,
      };
      reviews.set(review.branch.id, review);
      return Promise.resolve({ status: 'submitted', draft: summaryOf(review) });
    },

    listSubmittedDrafts: (actor, id) => {
      if (!hasRole(actor, ADMIN_ROLES) || visible(actor, id) === undefined) {
        return Promise.resolve([]);
      }
      return Promise.resolve(
        reviewsOf(actor, id)
          .filter((r) => r.branch.status === 'submitted')
          .slice(0, maxDraftsListed)
          .map(summaryOf),
      );
    },

    loadSubmittedDraft: (actor, id, branchId) => {
      if (!hasRole(actor, ADMIN_ROLES) || visible(actor, id) === undefined) {
        return Promise.resolve(null);
      }
      const review = reviews.get(branchId);
      if (
        review?.workspaceId !== actor.workspaceId ||
        review.branch.workbookId !== id ||
        review.branch.status !== 'submitted'
      ) {
        return Promise.resolve(null);
      }
      return Promise.resolve({
        draft: summaryOf(review),
        changes: structuredClone(review.changes),
      });
    },

    rejectDraft: (actor, id, branchId, note) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      if (visible(actor, id) === undefined) return Promise.resolve({ status: 'not_found' });
      const review = reviews.get(branchId);
      if (review?.workspaceId !== actor.workspaceId || review.branch.workbookId !== id) {
        const open = [...drafts.entries()].some(
          ([key, draft]) =>
            draft.branch.id === branchId && key.startsWith(`${actor.workspaceId}\u0000${id}\u0000`),
        );
        return Promise.resolve({ status: open ? 'not_submitted' : 'not_found' });
      }
      if (review.branch.status !== 'submitted') return Promise.resolve({ status: 'not_submitted' });
      const at = new Date(now()).toISOString();
      review.branch.status = 'rejected';
      review.branch.updatedAt = at;
      review.decidedAt = at;
      review.note = note;
      return Promise.resolve({ status: 'rejected', draft: summaryOf(review) });
    },

    loadOperationsSince: (actor, id, afterRevision) => {
      if (visible(actor, id) === undefined)
        return Promise.resolve({ status: 'listed', operations: [] });
      const since = log.filter(
        (entry) => entry.workbookId === id && entry.revision > afterRevision,
      );
      if (since.length > maxMergeLogEntries) return Promise.resolve({ status: 'too_many' });
      return Promise.resolve({
        status: 'listed',
        operations: since.map((entry) => structuredClone(entry.operation)),
      });
    },

    loadRollbackOperations: (actor, id, afterRevision, throughRevision) => {
      if (throughRevision <= afterRevision) {
        return Promise.resolve({ status: 'listed', operations: [] });
      }
      const entries =
        visible(actor, id) === undefined
          ? []
          : log.filter(
              (entry) =>
                entry.workbookId === id &&
                entry.revision > afterRevision &&
                entry.revision <= throughRevision,
            );
      const revisions = new Set(entries.map((entry) => entry.revision));
      if (revisions.size !== throughRevision - afterRevision) {
        return Promise.resolve({ status: 'incomplete' });
      }
      if (entries.length > maxRollbackLogEntries) return Promise.resolve({ status: 'too_many' });
      return Promise.resolve({
        status: 'listed',
        operations: entries.map((entry) => structuredClone(entry.operation)),
      });
    },

    listRevisionHistory: (actor, id, before) => {
      if (visible(actor, id) === undefined) {
        return Promise.resolve({ revisions: [], nextBefore: null });
      }
      const byRevision = new Map<number, OperationLogEntry[]>();
      for (const entry of log) {
        if (entry.workbookId !== id || (before !== null && entry.revision >= before)) continue;
        byRevision.set(entry.revision, [...(byRevision.get(entry.revision) ?? []), entry]);
      }
      const all: RevisionSummary[] = [...byRevision.entries()]
        .sort(([a], [b]) => b - a)
        .map(([revision, entries]) => {
          const [first] = entries;
          if (first === undefined) throw new Error('a revision without entries');
          const counts = new Map<string, number>();
          for (const entry of entries) {
            counts.set(entry.operation.kind, (counts.get(entry.operation.kind) ?? 0) + 1);
          }
          return {
            revision,
            appliedAt: first.appliedAt,
            authorId: first.authorId,
            authorName: first.authorName ?? null,
            branchId: first.branchId ?? null,
            branchName: first.branchName ?? null,
            operations: entries.length,
            kinds: OPERATION_KINDS.flatMap((kind) => {
              const count = counts.get(kind);
              return count === undefined ? [] : [{ kind, count }];
            }),
            rollback:
              first.rollbackRevision === null || first.rollbackRevision === undefined
                ? null
                : {
                    revision: first.rollbackRevision,
                    snapshotId: first.rollbackSnapshotId ?? null,
                    snapshotName: first.rollbackSnapshotName ?? null,
                  },
          };
        });
      const page = all.slice(0, maxHistoryRevisionsListed);
      const last = page.at(-1);
      return Promise.resolve({
        revisions: page,
        nextBefore:
          all.length > maxHistoryRevisionsListed && last !== undefined ? last.revision : null,
      });
    },

    createSnapshot: (actor, input) => {
      if (!hasRole(actor, WRITER_ROLES)) return Promise.resolve({ status: 'forbidden' });
      const stored = visible(actor, input.workbookId);
      if (stored === undefined) return Promise.resolve({ status: 'not_found' });
      const ofWorkbook = snapshots.filter(
        (s) => s.workspaceId === actor.workspaceId && s.workbookId === input.workbookId,
      );
      if (ofWorkbook.some((s) => s.name.toLowerCase() === input.name.toLowerCase())) {
        return Promise.resolve({ status: 'name_taken' });
      }
      if (ofWorkbook.length >= maxSnapshotsPerWorkbook) {
        return Promise.resolve({ status: 'too_many', max: maxSnapshotsPerWorkbook });
      }
      if (snapshots.some((s) => s.workspaceId === actor.workspaceId && s.id === input.id)) {
        return Promise.resolve({ status: 'id_taken' });
      }
      const snapshot: Snapshot = {
        id: input.id,
        workbookId: input.workbookId,
        name: input.name,
        revision: stored.workbook.revision,
        createdBy: actor.userId,
        createdAt: new Date(now()).toISOString(),
        workbook: structuredClone(stored.workbook),
      };
      snapshots.push({ ...snapshot, workspaceId: actor.workspaceId });
      return Promise.resolve({ status: 'created', snapshot: snapshotSummary(snapshot) });
    },

    listSnapshots: (actor, id) => {
      if (visible(actor, id) === undefined) return Promise.resolve([]);
      return Promise.resolve(
        snapshots
          .filter((s) => s.workspaceId === actor.workspaceId && s.workbookId === id)
          .reverse()
          .map(snapshotSummary),
      );
    },

    loadSnapshot: (actor, id, snapshotId) => {
      const found = snapshots.find(
        (s) => s.workspaceId === actor.workspaceId && s.workbookId === id && s.id === snapshotId,
      );
      if (visible(actor, id) === undefined || found === undefined) return Promise.resolve(null);
      return Promise.resolve({
        ...snapshotSummary(found),
        workbook: structuredClone(found.workbook),
      });
    },

    listCellHistory: (actor, cell, limit = maxLogEntriesPerPage) => {
      const entries =
        cellHistory.get(
          historyKey(actor.workspaceId, cell.workbookId, cell.tableId, cell.cellId),
        ) ?? [];
      return Promise.resolve(
        [...entries]
          .reverse()
          .slice(0, Math.min(Math.max(limit, 1), maxLogEntriesPerPage))
          .map((entry) => structuredClone(entry)),
      );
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
    /** Submitted and decided drafts by branch ID (for assertions). */
    reviews,
    /** Display names of users, as the users table has them (set by tests). */
    names,
    /** Snapshots, oldest first (for assertions). */
    snapshots,
    /** Records a past value of a cell, as a save of a cell with history on does (for tests). */
    recordCellValue: (
      workspaceId: string,
      id: WorkbookId,
      tableId: TableId,
      cellId: CellId,
      entry: HistoryEntry,
    ) => {
      const key = historyKey(workspaceId, id, tableId, cellId);
      cellHistory.set(key, [...(cellHistory.get(key) ?? []), entry]);
    },
  };
};
