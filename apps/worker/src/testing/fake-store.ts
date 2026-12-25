// Test support only (excluded from the build): an in-memory RunCellStore that follows the
// repository's rules for revision and values version (db.integration.test.ts in server-core checks
// those against PostgreSQL).
import { UserId, type Workbook, type WorkspaceId } from '@livetables/contracts';
import type { Actor, SaveOptions, SaveWorkbookResult } from '@livetables/server-core';
import type { RunCellStore } from '../jobs.js';

export interface FakeStore extends RunCellStore {
  workbook: Workbook | null;
  valuesVersion: number;
  admin: boolean;
  readonly saves: { previous: Workbook; next: Workbook; options: SaveOptions | undefined }[];
  /** Runs inside every save before its checks (simulates writers racing the job). */
  beforeSave: (() => void) | null;
}

export const createFakeStore = (workbook: Workbook): FakeStore => {
  const store: FakeStore = {
    workbook,
    valuesVersion: 1,
    admin: true,
    saves: [],
    beforeSave: null,
    actorForWorkspace: (workspaceId: WorkspaceId): Promise<Actor | null> =>
      Promise.resolve(
        store.admin ? { userId: UserId.parse('admin'), workspaceId, role: 'admin' } : null,
      ),
    loadWorkbookState: () =>
      Promise.resolve(
        store.workbook === null
          ? null
          : { workbook: store.workbook, valuesVersion: store.valuesVersion },
      ),
    saveWorkbookParts: (_actor, previous, next, options): Promise<SaveWorkbookResult> => {
      store.beforeSave?.();
      const stored = store.workbook;
      if (stored === null) return Promise.resolve({ status: 'not_found' });
      if (stored.revision !== previous.revision) {
        return Promise.resolve({ status: 'conflict', revision: stored.revision });
      }
      if (options?.valuesVersion !== undefined && options.valuesVersion !== store.valuesVersion) {
        return Promise.resolve({ status: 'values_changed', valuesVersion: store.valuesVersion });
      }
      store.saves.push({ previous, next, options });
      store.workbook = next;
      store.valuesVersion += 1;
      return Promise.resolve({
        status: 'saved',
        revision: next.revision,
        valuesVersion: store.valuesVersion,
        written: { header: true, tables: 0, chunks: 0, schemas: 0 },
      });
    },
  };
  return store;
};
