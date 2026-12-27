// Test support: snapshots, revisions and a fake of the history routes (P44).
import {
  CellValueHistory,
  RevisionSummary,
  SnapshotId,
  SnapshotSummary,
  type ChangeHistory,
  type CreateSnapshotRequest,
  type IdempotencyKey,
  type RollbackRequest,
  type RollbackResult,
  type SnapshotList,
} from '@livetables/contracts';
import type { ApiResult } from '../api/client.js';
import type { HistoryApi } from '../api/history.js';
import { ok } from '../session/testing.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';

export const BEFORE_SNAPSHOT: SnapshotSummary = SnapshotSummary.parse({
  id: 'sn_before',
  workbookId: sampleWorkbook.id,
  name: '<b>Before prices</b>',
  revision: 1,
  createdBy: 'u_mia',
  createdByName: 'Mia',
  createdAt: '2026-12-26T09:00:00Z',
});

/** Revision `revision`: Ann changed two cell values. */
export const revisionOf = (revision: number, extra: Partial<RevisionSummary> = {}) =>
  RevisionSummary.parse({
    revision,
    appliedAt: '2026-12-26T10:00:00Z',
    authorId: 'u_ann',
    authorName: 'Ann',
    branchId: null,
    branchName: null,
    operations: 2,
    kinds: [{ kind: 'setCellValue', count: 2 }],
    rollback: null,
    ...extra,
  });

export type HistoryCall =
  | { readonly method: 'snapshots' }
  | {
      readonly method: 'createSnapshot';
      readonly request: CreateSnapshotRequest;
      readonly key: IdempotencyKey;
    }
  | { readonly method: 'rollback'; readonly request: RollbackRequest; readonly key: IdempotencyKey }
  | { readonly method: 'changes'; readonly before: number | null }
  | { readonly method: 'cellHistory'; readonly cellId: string };

export interface HistoryAnswers {
  snapshots: () => ApiResult<SnapshotList>;
  createSnapshot: (request: CreateSnapshotRequest) => ApiResult<SnapshotSummary>;
  rollback: () => ApiResult<RollbackResult>;
  changes: (before: number | null) => ApiResult<ChangeHistory>;
  cellHistory: () => ApiResult<CellValueHistory>;
}

export const fakeHistoryApi = () => {
  const calls: HistoryCall[] = [];
  const answers: HistoryAnswers = {
    snapshots: () => ok({ snapshots: [BEFORE_SNAPSHOT] }),
    createSnapshot: (request) =>
      ok({ ...BEFORE_SNAPSHOT, id: SnapshotId.parse('sn_new'), name: request.name }),
    rollback: () => ok({ revision: 4, restoredRevision: 1, undone: 4 }),
    changes: () =>
      ok({ revisions: [revisionOf(3), revisionOf(2), revisionOf(1)], nextBefore: null }),
    cellHistory: () =>
      ok(CellValueHistory.parse({ tableId: 'order', cellId: 'order-total-1', entries: [] })),
  };
  const api: HistoryApi = {
    snapshots: () => {
      calls.push({ method: 'snapshots' });
      return Promise.resolve(answers.snapshots());
    },
    createSnapshot: (_workbookId, request, key) => {
      calls.push({ method: 'createSnapshot', request, key });
      return Promise.resolve(answers.createSnapshot(request));
    },
    rollback: (_workbookId, request, key) => {
      calls.push({ method: 'rollback', request, key });
      return Promise.resolve(answers.rollback());
    },
    changes: (_workbookId, before = null) => {
      calls.push({ method: 'changes', before });
      return Promise.resolve(answers.changes(before));
    },
    cellHistory: (_workbookId, _tableId, cellId) => {
      calls.push({ method: 'cellHistory', cellId });
      return Promise.resolve(answers.cellHistory());
    },
  };
  return { api, calls, answers };
};
