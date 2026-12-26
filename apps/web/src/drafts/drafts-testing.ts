// Test helpers for the approval flow screens (P43): draft fixtures and a fake DraftsApi whose
// answers the test scripts. It records every call.
import {
  DraftReview,
  DraftSummary,
  MergeConflict,
  type ApproveDraftRequest,
  type BranchId,
  type DraftDecision,
  type DraftList,
  type IdempotencyKey,
  type MyDrafts,
  type RejectDraftRequest,
  type SubmitDraftRequest,
} from '@livetables/contracts';
import type { ApiResult } from '../api/client.js';
import type { DraftsApi } from '../api/drafts.js';
import { ok } from '../session/testing.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';

export const MIA_DRAFT: DraftSummary = DraftSummary.parse({
  branchId: 'br_mia',
  workbookId: sampleWorkbook.id,
  name: '<i>Price fixes</i>',
  authorId: 'u_mia',
  authorName: 'Mia',
  status: 'submitted',
  baseRevision: 0,
  changes: 2,
  createdAt: '2026-12-26T09:00:00Z',
  submittedAt: '2026-12-26T10:00:00Z',
  decidedAt: null,
  note: null,
  mergedRevision: null,
});

/** A conflict on one number cell: main says 4, the draft 9. */
export const QUANTITY_CONFLICT: MergeConflict = MergeConflict.parse({
  key: 'cell:order:order-r1:order-quantity',
  reason: 'changedOnMain',
  operations: ['op-a'],
  tableId: 'order',
  tableName: 'Order',
  cells: [
    {
      tableId: 'order',
      rowId: 'order-r1',
      columnId: 'order-quantity',
      cellId: 'order-quantity-1',
      tableName: 'Order',
      columnName: 'Quantity',
      rowNumber: 1,
      rowName: null,
      mainValue: { type: 'number', value: '4' },
      draftValue: { type: 'number', value: '9' },
    },
  ],
  draftPossible: true,
  editable: true,
});

/** A draft whose change no longer applies: only keeping main is possible. */
export const GONE_CONFLICT: MergeConflict = MergeConflict.parse({
  key: 'row:order:order-r9',
  reason: 'notApplicable',
  operations: ['op-b'],
  tableId: 'order',
  tableName: 'Order',
  cells: [],
  draftPossible: false,
  editable: false,
});

export const reviewOf = (conflicts: readonly MergeConflict[]): DraftReview =>
  DraftReview.parse({
    draft: MIA_DRAFT,
    workbook: sampleWorkbook,
    merged: { ...sampleWorkbook, name: 'Merged' },
    conflicts,
  });

export type DraftsCall =
  | { readonly method: 'mine' | 'list' }
  | { readonly method: 'review'; readonly id: BranchId }
  | {
      readonly method: 'submit';
      readonly request: SubmitDraftRequest;
      readonly key: IdempotencyKey;
    }
  | {
      readonly method: 'approve';
      readonly id: BranchId;
      readonly request: ApproveDraftRequest;
      readonly key: IdempotencyKey;
    }
  | {
      readonly method: 'reject';
      readonly id: BranchId;
      readonly request: RejectDraftRequest;
      readonly key: IdempotencyKey;
    };

/** The fake's answers; each can be replaced by the test. */
export interface DraftsAnswers {
  mine: () => ApiResult<MyDrafts>;
  submit: () => ApiResult<DraftSummary>;
  list: () => ApiResult<DraftList>;
  review: () => ApiResult<DraftReview>;
  approve: () => ApiResult<DraftDecision>;
  reject: () => ApiResult<DraftSummary>;
}

export const fakeDraftsApi = () => {
  const calls: DraftsCall[] = [];
  const answers: DraftsAnswers = {
    mine: () => ok({ open: null, submitted: null, lastDecision: null }),
    submit: () => ok(MIA_DRAFT),
    list: () => ok({ drafts: [MIA_DRAFT] }),
    review: () => ok(reviewOf([QUANTITY_CONFLICT])),
    approve: () =>
      ok({ draft: { ...MIA_DRAFT, status: 'approved', mergedRevision: 1 }, revision: 1 }),
    reject: () => ok({ ...MIA_DRAFT, status: 'rejected' }),
  };
  const api: DraftsApi = {
    mine: () => {
      calls.push({ method: 'mine' });
      return Promise.resolve(answers.mine());
    },
    submit: (_workbookId, request, key) => {
      calls.push({ method: 'submit', request, key });
      return Promise.resolve(answers.submit());
    },
    list: () => {
      calls.push({ method: 'list' });
      return Promise.resolve(answers.list());
    },
    review: (_workbookId, id) => {
      calls.push({ method: 'review', id });
      return Promise.resolve(answers.review());
    },
    approve: (_workbookId, id, request, key) => {
      calls.push({ method: 'approve', id, request, key });
      return Promise.resolve(answers.approve());
    },
    reject: (_workbookId, id, request, key) => {
      calls.push({ method: 'reject', id, request, key });
      return Promise.resolve(answers.reject());
    },
  };
  return { api, calls, answers };
};
