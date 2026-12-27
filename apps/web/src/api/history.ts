// The API's snapshot, rollback and history routes (apps/api/src/workbooks/history-routes.ts,
// P44), typed by the contracts schemas: a workbook's snapshots (list, take one), an admin's
// rollback, the change history of main and the past values of a live cell with history on.
import {
  CellValueHistory,
  ChangeHistory,
  RollbackResult,
  SnapshotList,
  SnapshotSummary,
  type CellId,
  type CreateSnapshotRequest,
  type IdempotencyKey,
  type RollbackRequest,
  type TableId,
  type WorkbookId,
} from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

export interface HistoryApi {
  /** The workbook's snapshots, newest first. */
  readonly snapshots: (workbookId: WorkbookId) => Promise<ApiResult<SnapshotList>>;
  /** Takes a snapshot of the workbook under a name (admins and members). */
  readonly createSnapshot: (
    workbookId: WorkbookId,
    request: CreateSnapshotRequest,
    key: IdempotencyKey,
  ) => Promise<ApiResult<SnapshotSummary>>;
  /** Restores a snapshot or an earlier revision, as a new revision (admins only). */
  readonly rollback: (
    workbookId: WorkbookId,
    request: RollbackRequest,
    key: IdempotencyKey,
  ) => Promise<ApiResult<RollbackResult>>;
  /** A page of the change history, newest first; `before` continues after a page. */
  readonly changes: (
    workbookId: WorkbookId,
    before?: number | null,
  ) => Promise<ApiResult<ChangeHistory>>;
  /** The past values of a live cell with history on, newest first. */
  readonly cellHistory: (
    workbookId: WorkbookId,
    tableId: TableId,
    cellId: CellId,
  ) => Promise<ApiResult<CellValueHistory>>;
}

const workbookPath = (workbookId: WorkbookId) => `/workbooks/${encodeURIComponent(workbookId)}`;

export const historyApi = (client: ApiClient): HistoryApi => ({
  snapshots: (workbookId) => client.get(`${workbookPath(workbookId)}/snapshots`, SnapshotList),
  createSnapshot: (workbookId, request, key) =>
    client.mutate('POST', `${workbookPath(workbookId)}/snapshots`, SnapshotSummary, {
      body: request,
      idempotencyKey: key,
    }),
  rollback: (workbookId, request, key) =>
    client.mutate('POST', `${workbookPath(workbookId)}/rollback`, RollbackResult, {
      body: request,
      idempotencyKey: key,
    }),
  changes: (workbookId, before = null) =>
    client.get(
      `${workbookPath(workbookId)}/history${before === null ? '' : `?before=${String(before)}`}`,
      ChangeHistory,
    ),
  cellHistory: (workbookId, tableId, cellId) =>
    client.get(
      `${workbookPath(workbookId)}/tables/${encodeURIComponent(tableId)}/cells/${encodeURIComponent(cellId)}/history`,
      CellValueHistory,
    ),
});
