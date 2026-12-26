// The API's approval flow routes (apps/api/src/workbooks/review-routes.ts, P43), typed by the
// contracts schemas: a member's own drafts and submitting the open one, and an admin's review of
// the submitted drafts (list, detail with the conflicts, approve, reject).
import {
  DraftDecision,
  DraftList,
  DraftReview,
  DraftSummary,
  MyDrafts,
  type ApproveDraftRequest,
  type BranchId,
  type IdempotencyKey,
  type RejectDraftRequest,
  type SubmitDraftRequest,
  type WorkbookId,
} from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

export interface DraftsApi {
  /** The signed-in user's own drafts of the workbook: open, submitted and the last decided. */
  readonly mine: (workbookId: WorkbookId) => Promise<ApiResult<MyDrafts>>;
  /** Submits the member's open draft for review under a name. */
  readonly submit: (
    workbookId: WorkbookId,
    request: SubmitDraftRequest,
    key: IdempotencyKey,
  ) => Promise<ApiResult<DraftSummary>>;
  /** The submitted drafts, oldest first (admins only). */
  readonly list: (workbookId: WorkbookId) => Promise<ApiResult<DraftList>>;
  /** One submitted draft: main, the merged result and the conflicts (admins only). */
  readonly review: (workbookId: WorkbookId, id: BranchId) => Promise<ApiResult<DraftReview>>;
  /** Merges the draft into main with a resolution per conflict (admins only). */
  readonly approve: (
    workbookId: WorkbookId,
    id: BranchId,
    request: ApproveDraftRequest,
    key: IdempotencyKey,
  ) => Promise<ApiResult<DraftDecision>>;
  /** Rejects the draft with an optional note (admins only). */
  readonly reject: (
    workbookId: WorkbookId,
    id: BranchId,
    request: RejectDraftRequest,
    key: IdempotencyKey,
  ) => Promise<ApiResult<DraftSummary>>;
}

const workbookPath = (workbookId: WorkbookId) => `/workbooks/${encodeURIComponent(workbookId)}`;
const draftPath = (workbookId: WorkbookId, id: BranchId) =>
  `${workbookPath(workbookId)}/drafts/${encodeURIComponent(id)}`;

export const draftsApi = (client: ApiClient): DraftsApi => ({
  mine: (workbookId) => client.get(`${workbookPath(workbookId)}/draft`, MyDrafts),
  submit: (workbookId, request, key) =>
    client.mutate('POST', `${workbookPath(workbookId)}/draft/submit`, DraftSummary, {
      body: request,
      idempotencyKey: key,
    }),
  list: (workbookId) => client.get(`${workbookPath(workbookId)}/drafts`, DraftList),
  review: (workbookId, id) => client.get(draftPath(workbookId, id), DraftReview),
  approve: (workbookId, id, request, key) =>
    client.mutate('POST', `${draftPath(workbookId, id)}/approve`, DraftDecision, {
      body: request,
      idempotencyKey: key,
    }),
  reject: (workbookId, id, request, key) =>
    client.mutate('POST', `${draftPath(workbookId, id)}/reject`, DraftSummary, {
      body: request,
      idempotencyKey: key,
    }),
});
