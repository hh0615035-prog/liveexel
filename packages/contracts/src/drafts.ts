import { z } from 'zod';
import { BranchId, OperationId, SnapshotId, UserId, WorkbookId } from './ids.js';
import { Operation } from './operation.js';
import { UtcDateTime } from './values.js';
import { DisplayName, Workbook } from './workbook.js';

/**
 * Drafts, snapshots and the operations log (P41, AGENTS.md invariant 20). Admins change main
 * directly; a member's operations are stored as Changes on that member's open draft (a Branch).
 * A draft is an overlay on main, not a copy: its author sees main with the draft's Changes
 * applied, everyone else sees main only.
 */

/** A workbook revision: the optimistic concurrency counter of main (never the data format). */
export const Revision = z.int().min(0);

/**
 * Where a draft is in the approval flow:
 * - `open`: its author is still editing it (at most one open draft per author and workbook);
 * - `submitted`: sent for an admin's review, no longer edited;
 * - `approved`: an admin merged it into main;
 * - `rejected`: an admin turned it down;
 * - `discarded`: its author dropped it.
 */
export const BranchStatus = z.enum(['open', 'submitted', 'approved', 'rejected', 'discarded']);
export type BranchStatus = z.infer<typeof BranchStatus>;

/** A draft: an author's overlay on main, based on the main revision it was started from. */
export const Branch = z
  .object({
    id: BranchId,
    workbookId: WorkbookId,
    authorId: UserId,
    /** The main revision when the draft was started. */
    baseRevision: Revision,
    status: BranchStatus,
    createdAt: UtcDateTime,
    updatedAt: UtcDateTime,
  })
  .strict();
export type Branch = z.infer<typeof Branch>;

/** One stored operation of a draft, in the order its author made them (`seq` from 1). */
export const Change = z
  .object({
    branchId: BranchId,
    seq: z.int().min(1),
    operation: Operation,
    authorId: UserId,
    /** The main revision the author's view showed when the operation was made. */
    baseRevision: Revision,
    createdAt: UtcDateTime,
  })
  .strict();
export type Change = z.infer<typeof Change>;

/** A named, immutable copy of a workbook's full state at one main revision. */
export const Snapshot = z
  .object({
    id: SnapshotId,
    workbookId: WorkbookId,
    name: DisplayName,
    /** The main revision the copy was taken at. */
    revision: Revision,
    workbook: Workbook,
    /** Null when the account that took it was deleted. */
    createdBy: UserId.nullable(),
    /** Its display name now (P44); null when the account was deleted. */
    createdByName: z.string().nullable().optional(),
    createdAt: UtcDateTime,
  })
  .strict()
  .refine((s) => s.workbook.id === s.workbookId && s.workbook.revision === s.revision, {
    message: 'the copy must be of this workbook at this revision',
    path: ['workbook'],
  });
export type Snapshot = z.infer<typeof Snapshot>;

/** A snapshot in a list: without the copy itself. */
export const SnapshotSummary = z
  .object({
    id: SnapshotId,
    workbookId: WorkbookId,
    name: DisplayName,
    revision: Revision,
    createdBy: UserId.nullable(),
    /** Its display name now (P44); null when the account was deleted. */
    createdByName: z.string().nullable().optional(),
    createdAt: UtcDateTime,
  })
  .strict();
export type SnapshotSummary = z.infer<typeof SnapshotSummary>;

/**
 * One operation applied to main: the revision it produced (every operation of one batch shares
 * it), its place in that batch (`seq` from 0) and who applied it (null: the account was deleted).
 */
export const OperationLogEntry = z
  .object({
    workbookId: WorkbookId,
    revision: z.int().min(1),
    seq: z.int().min(0),
    operation: Operation,
    authorId: UserId.nullable(),
    appliedAt: UtcDateTime,
    /** The author's display name when it was applied (P43; absent in entries from before). */
    authorName: z.string().nullable().optional(),
    /** The approved draft it came from (P43); null for an admin's direct change. */
    branchId: BranchId.nullable().optional(),
    /** That draft's name. */
    branchName: z.string().nullable().optional(),
    /** A rollback (P44): the revision whose state it restored; null for any other change. */
    rollbackRevision: Revision.nullable().optional(),
    /** The snapshot it restored, when it was a rollback to one. */
    rollbackSnapshotId: SnapshotId.nullable().optional(),
    /** That snapshot's name. */
    rollbackSnapshotName: z.string().nullable().optional(),
  })
  .strict();
export type OperationLogEntry = z.infer<typeof OperationLogEntry>;

/**
 * What `GET /workbooks/:id` adds when it shows its author main with their open draft: the draft,
 * how many Changes it has, and the operations of Changes that no longer apply to main (main
 * changed the same thing since); those are left out of the view.
 */
export const DraftOverlayInfo = z
  .object({
    branchId: BranchId,
    baseRevision: Revision,
    changes: z.int().min(0),
    skipped: z.array(OperationId),
  })
  .strict();
export type DraftOverlayInfo = z.infer<typeof DraftOverlayInfo>;
