// The API's workbook routes (apps/api/src/workbooks/routes.ts), typed by the contracts schemas.
import {
  CreatedWorkbook,
  DeletedWorkbook,
  WorkbookDetail,
  WorkbookList,
  WorkbookOperationsResult,
  WorkbookValues,
  type IdempotencyKey,
  type Workbook,
  type WorkbookId,
  type WorkbookOperationsRequest,
} from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

export interface WorkbooksApi {
  /** The workbooks of the signed-in workspace, by name. */
  readonly list: () => Promise<ApiResult<WorkbookList>>;
  /** Stores a full workbook; the server gives it a new ID and computes its cells. */
  readonly create: (workbook: Workbook) => Promise<ApiResult<CreatedWorkbook>>;
  /** One workbook, with the server's values. */
  readonly get: (id: WorkbookId) => Promise<ApiResult<WorkbookDetail>>;
  /** Soft delete. */
  readonly remove: (id: WorkbookId) => Promise<ApiResult<DeletedWorkbook>>;
  /**
   * Sends a batch of operations made on `request.baseRevision`. `key` is the batch's
   * Idempotency-Key: a retry of the same batch sends the same key, so the server applies it
   * once and answers the retry with the stored result.
   */
  readonly sendOperations: (
    id: WorkbookId,
    request: WorkbookOperationsRequest,
    key: IdempotencyKey,
  ) => Promise<ApiResult<WorkbookOperationsResult>>;
  /**
   * The values and errors of the live cells that changed after values version `since` (0: every
   * live cell), with the values version to ask with next time.
   */
  readonly values: (id: WorkbookId, since: number) => Promise<ApiResult<WorkbookValues>>;
}

const path = (id: WorkbookId) => `/workbooks/${encodeURIComponent(id)}`;

export const workbooksApi = (client: ApiClient): WorkbooksApi => ({
  list: () => client.get('/workbooks', WorkbookList),
  create: (workbook) => client.mutate('POST', '/workbooks', CreatedWorkbook, { body: workbook }),
  get: (id) => client.get(path(id), WorkbookDetail),
  remove: (id) => client.mutate('DELETE', path(id), DeletedWorkbook),
  sendOperations: (id, request, key) =>
    client.mutate('POST', `${path(id)}/operations`, WorkbookOperationsResult, {
      body: request,
      idempotencyKey: key,
    }),
  values: (id, since) => client.get(`${path(id)}/values?since=${String(since)}`, WorkbookValues),
});
