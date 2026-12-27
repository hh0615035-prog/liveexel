import {
  createBranchRepository,
  createCellHistoryRepository,
  createIdempotencyRepository,
  createOperationLogRepository,
  createSnapshotRepository,
  createWorkbookRepository,
  type BranchRepository,
  type CellHistoryRepository,
  type Database,
  type IdempotencyRepository,
  type OperationLogRepository,
  type SnapshotRepository,
  type WorkbookRepository,
} from '@livetables/server-core';

/**
 * Everything the workbook routes need from the database. In production it is backed by the
 * server-core repositories (`createPostgresWorkbookStore`); tests use an in-memory stand-in with
 * the same rules. Every method takes the acting user and checks access inside the query.
 */
export type WorkbookStore = Pick<
  WorkbookRepository,
  | 'listWorkbooks'
  | 'createWorkbook'
  | 'loadWorkbook'
  | 'loadWorkbookState'
  | 'loadWorkbookValues'
  | 'saveWorkbookParts'
  | 'deleteWorkbook'
> &
  Pick<
    IdempotencyRepository,
    'claimIdempotencyKey' | 'completeIdempotencyKey' | 'releaseIdempotencyKey'
  > &
  Pick<
    BranchRepository,
    | 'loadOpenDraft'
    | 'appendDraftChanges'
    | 'loadAuthorDrafts'
    | 'loadMyDrafts'
    | 'submitDraft'
    | 'listSubmittedDrafts'
    | 'loadSubmittedDraft'
    | 'rejectDraft'
  > &
  Pick<
    OperationLogRepository,
    'loadOperationsSince' | 'loadRollbackOperations' | 'listRevisionHistory'
  > &
  Pick<SnapshotRepository, 'createSnapshot' | 'listSnapshots' | 'loadSnapshot'> &
  Pick<CellHistoryRepository, 'listCellHistory'>;

export const createPostgresWorkbookStore = (db: Database): WorkbookStore => {
  const workbooks = createWorkbookRepository(db);
  const idempotency = createIdempotencyRepository(db);
  const branches = createBranchRepository(db);
  const log = createOperationLogRepository(db);
  const snapshots = createSnapshotRepository(db);
  const cellHistory = createCellHistoryRepository(db);
  return {
    listWorkbooks: workbooks.listWorkbooks,
    createWorkbook: workbooks.createWorkbook,
    loadWorkbook: workbooks.loadWorkbook,
    loadWorkbookState: workbooks.loadWorkbookState,
    loadWorkbookValues: workbooks.loadWorkbookValues,
    saveWorkbookParts: workbooks.saveWorkbookParts,
    deleteWorkbook: workbooks.deleteWorkbook,
    claimIdempotencyKey: idempotency.claimIdempotencyKey,
    completeIdempotencyKey: idempotency.completeIdempotencyKey,
    releaseIdempotencyKey: idempotency.releaseIdempotencyKey,
    loadOpenDraft: branches.loadOpenDraft,
    appendDraftChanges: branches.appendDraftChanges,
    loadAuthorDrafts: branches.loadAuthorDrafts,
    loadMyDrafts: branches.loadMyDrafts,
    submitDraft: branches.submitDraft,
    listSubmittedDrafts: branches.listSubmittedDrafts,
    loadSubmittedDraft: branches.loadSubmittedDraft,
    rejectDraft: branches.rejectDraft,
    loadOperationsSince: log.loadOperationsSince,
    loadRollbackOperations: log.loadRollbackOperations,
    listRevisionHistory: log.listRevisionHistory,
    createSnapshot: snapshots.createSnapshot,
    listSnapshots: snapshots.listSnapshots,
    loadSnapshot: snapshots.loadSnapshot,
    listCellHistory: cellHistory.listCellHistory,
  };
};
