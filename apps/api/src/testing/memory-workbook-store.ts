// Test support only (excluded from the build): an in-memory WorkbookStore with the same rules as
// the server-core repositories (workspace ownership, admin-only writes, soft delete, optimistic
// concurrency, Idempotency-Keys per user and workspace), which db.integration.test.ts checks
// against PostgreSQL. Membership and blocking are left to the session guard here.
import type { IdempotencyKey, Workbook, WorkbookId } from '@livetables/contracts';
import { ADMIN_ROLES, hasRole, type Actor, type WorkbookSummary } from '@livetables/server-core';
import type { WorkbookStore } from '../workbooks/store.js';

export interface StoredWorkbook {
  workbook: Workbook;
  deleted: boolean;
  updatedAt: Date;
}

export interface StoredKey {
  readonly hash: string;
  response: { readonly status: number; readonly body: unknown } | null;
}

export const createMemoryWorkbookStore = (now: () => number) => {
  const workbooks = new Map<WorkbookId, StoredWorkbook>();
  const keys = new Map<string, StoredKey>();
  /** Runs inside every save, before the revision check (to simulate concurrent writers). */
  const hooks: { beforeSave: (() => void) | null } = { beforeSave: null };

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

    createWorkbook: (actor, workbook) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      if (workbooks.has(workbook.id)) return Promise.resolve({ status: 'id_taken' });
      workbooks.set(workbook.id, {
        workbook: structuredClone({ ...workbook, workspaceId: actor.workspaceId }),
        deleted: false,
        updatedAt: new Date(now()),
      });
      return Promise.resolve({
        status: 'created',
        written: { header: true, tables: workbook.tables.length, chunks: 0, schemas: 0 },
      });
    },

    loadWorkbook: (actor, id) => {
      const stored = visible(actor, id);
      return Promise.resolve(stored === undefined ? null : structuredClone(stored.workbook));
    },

    saveWorkbookParts: (actor, previous, next) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      hooks.beforeSave?.();
      const stored = visible(actor, next.id);
      if (stored === undefined) return Promise.resolve({ status: 'not_found' });
      if (stored.workbook.revision !== previous.revision) {
        return Promise.resolve({ status: 'conflict', revision: stored.workbook.revision });
      }
      stored.workbook = structuredClone({ ...next, workspaceId: actor.workspaceId });
      stored.updatedAt = new Date(now());
      return Promise.resolve({
        status: 'saved',
        revision: next.revision,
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
  };
};
