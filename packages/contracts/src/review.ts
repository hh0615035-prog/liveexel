import { z } from 'zod';
import { BranchStatus, Revision } from './drafts.js';
import {
  BranchId,
  CellId,
  ColumnId,
  OperationId,
  RowId,
  TableId,
  UserId,
  WorkbookId,
} from './ids.js';
import { maxChangesPerDraft, maxDraftNoteLength, maxNameLength } from './limits.js';
import { CellValue, UtcDateTime } from './values.js';
import { DisplayName, Workbook } from './workbook.js';

/**
 * The approval flow (P43): a member submits their open draft; an admin approves it (its Changes
 * are applied to main in order, in one transaction, as one new revision) or rejects it, with an
 * optional note. Before approving, every conflict with main must be resolved, cell by cell.
 */

/** An admin's note on a decision, shown to the draft's author. */
export const DraftNote = z.string().max(maxDraftNoteLength);

/** A draft as the approval flow shows it. */
export const DraftSummary = z
  .object({
    branchId: BranchId,
    workbookId: WorkbookId,
    /** Given by its author when submitting; null while it is open. */
    name: DisplayName.nullable(),
    authorId: UserId,
    /** The author's display name now. */
    authorName: z.string(),
    status: BranchStatus,
    /** Main's revision when the draft was started. */
    baseRevision: Revision,
    /** How many Changes it holds. */
    changes: z.int().min(0),
    createdAt: UtcDateTime,
    submittedAt: UtcDateTime.nullable(),
    decidedAt: UtcDateTime.nullable(),
    /** The admin's note with the decision; null without one (or before the decision). */
    note: DraftNote.nullable(),
    /** The main revision an approved draft became. */
    mergedRevision: z.int().min(1).nullable(),
  })
  .strict();
export type DraftSummary = z.infer<typeof DraftSummary>;

/** Response data of `GET /workbooks/:id/drafts` (admins): the submitted drafts, oldest first. */
export const DraftList = z.object({ drafts: z.array(DraftSummary) }).strict();
export type DraftList = z.infer<typeof DraftList>;

/**
 * Response data of `GET /workbooks/:id/draft`: the signed-in member's own drafts of a workbook,
 * each null when there is none: the one being edited, the one waiting for review, and the
 * latest decided one (approved or rejected).
 */
export const MyDrafts = z
  .object({
    open: DraftSummary.nullable(),
    submitted: DraftSummary.nullable(),
    lastDecision: DraftSummary.nullable(),
  })
  .strict();
export type MyDrafts = z.infer<typeof MyDrafts>;

/** Body of `POST /workbooks/:id/draft/submit`. */
export const SubmitDraftRequest = z.object({ name: DisplayName }).strict();
export type SubmitDraftRequest = z.infer<typeof SubmitDraftRequest>;

/** Body of `POST /workbooks/:id/drafts/:branchId/reject`. */
export const RejectDraftRequest = z.object({ note: DraftNote.optional() }).strict();
export type RejectDraftRequest = z.infer<typeof RejectDraftRequest>;

/** Identifies one conflict of a merge (stable while main and the draft do not change). */
export const ConflictKey = z
  .string()
  .min(1)
  .max(maxNameLength * 4);

/**
 * How an admin resolves one conflict:
 * - `main`: keep main; the draft's operations in the conflict are dropped;
 * - `draft`: keep the draft; its operations are applied on main as it is now;
 * - `edit`: keep main and give the conflict's one cell this value.
 */
export const MergeResolution = z.discriminatedUnion('choice', [
  z.object({ key: ConflictKey, choice: z.literal('main') }).strict(),
  z.object({ key: ConflictKey, choice: z.literal('draft') }).strict(),
  z.object({ key: ConflictKey, choice: z.literal('edit'), value: CellValue }).strict(),
]);
export type MergeResolution = z.infer<typeof MergeResolution>;
export type MergeChoice = MergeResolution['choice'];

/** Body of `POST /workbooks/:id/drafts/:branchId/approve`. */
export const ApproveDraftRequest = z
  .object({
    /** Main's revision the admin reviewed; another one is a CONFLICT. */
    baseRevision: Revision,
    /** One per conflict of the review (none without conflicts). */
    resolutions: z.array(MergeResolution).max(maxChangesPerDraft),
    note: DraftNote.optional(),
  })
  .strict();
export type ApproveDraftRequest = z.infer<typeof ApproveDraftRequest>;

/** A cell of a conflict, with main's value and the value keeping the draft would give it. */
export const MergeConflictCell = z
  .object({
    tableId: TableId,
    rowId: RowId,
    columnId: ColumnId,
    cellId: CellId,
    tableName: z.string(),
    columnName: z.string(),
    /** Counted from 1; null when the row no longer exists on main. */
    rowNumber: z.int().min(1).nullable(),
    rowName: z.string().nullable(),
    /** Null: empty, or no such cell. */
    mainValue: CellValue.nullable(),
    /** Null: empty or removed; also null when keeping the draft is not possible. */
    draftValue: CellValue.nullable(),
  })
  .strict();
export type MergeConflictCell = z.infer<typeof MergeConflictCell>;

/**
 * Why a part of a draft cannot merge by itself:
 * - `changedOnMain`: main changed a cell (per the operations log) after the draft's base revision
 *   that the draft also changed;
 * - `notApplicable`: a Change of the draft no longer applies to main (what it changes is gone,
 *   or was changed in another way).
 */
export const ConflictReason = z.enum(['changedOnMain', 'notApplicable']);
export type ConflictReason = z.infer<typeof ConflictReason>;

export const MergeConflict = z
  .object({
    key: ConflictKey,
    reason: ConflictReason,
    /** The draft's operations held by the conflict, in order. */
    operations: z.array(OperationId).min(1),
    /** The table it is in; null for a custom block. */
    tableId: TableId.nullable(),
    tableName: z.string().nullable(),
    cells: z.array(MergeConflictCell),
    /** Whether `draft` is possible (its operations still apply once refreshed). */
    draftPossible: z.boolean(),
    /** Whether `edit` is possible: the conflict has exactly one cell, which exists on main. */
    editable: z.boolean(),
  })
  .strict();
export type MergeConflict = z.infer<typeof MergeConflict>;

/**
 * Response data of `GET /workbooks/:id/drafts/:branchId` (admins): a submitted draft with main
 * as it is now, main with the draft's parts that merge cleanly (for the diff), and the conflicts.
 */
export const DraftReview = z
  .object({
    draft: DraftSummary,
    workbook: Workbook,
    merged: Workbook,
    conflicts: z.array(MergeConflict),
  })
  .strict();
export type DraftReview = z.infer<typeof DraftReview>;

/** Response data of submit, approve and reject: the draft afterwards and main's revision. */
export const DraftDecision = z.object({ draft: DraftSummary, revision: Revision }).strict();
export type DraftDecision = z.infer<typeof DraftDecision>;
