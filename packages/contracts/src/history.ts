// Snapshots, rollback and the change history of a workbook (P44): request and response shapes of
// the snapshot, rollback and history routes, and a live cell's past values.
import { z } from 'zod';
import { BranchId, CellId, SnapshotId, TableId, UserId } from './ids.js';
import { Revision, SnapshotSummary } from './drafts.js';
import { maxCellHistoryEntriesListed, maxHistoryRevisionsListed } from './limits.js';
import type { OperationKind } from './operation.js';
import { CellValue, UtcDateTime } from './values.js';
import { DisplayName } from './workbook.js';

/** Every operation kind, in the order of the Operation union. */
export const OPERATION_KINDS = [
  'setCellValue',
  'setCellSchema',
  'setCellSettings',
  'setCellStyle',
  'addTable',
  'removeTable',
  'renameTable',
  'moveTable',
  'resizeTable',
  'addColumn',
  'removeColumn',
  'renameColumn',
  'changeColumnType',
  'addRow',
  'removeRow',
  'renameRow',
  'setRowHeight',
  'setColumnWidth',
  'setColumnFormat',
  'mergeCells',
  'unmergeCells',
  'setCustomBlock',
] as const satisfies readonly OperationKind[];

export const OperationKindName = z.enum(OPERATION_KINDS);
export type OperationKindName = z.infer<typeof OperationKindName>;

/** Takes a snapshot of main under a name, unique in the workbook (case ignored). */
export const CreateSnapshotRequest = z.object({ name: DisplayName }).strict();
export type CreateSnapshotRequest = z.infer<typeof CreateSnapshotRequest>;

export const SnapshotList = z.object({ snapshots: z.array(SnapshotSummary) }).strict();
export type SnapshotList = z.infer<typeof SnapshotList>;

/** What a rollback restores: a snapshot, or main as it was right after a revision. */
export const RollbackTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('snapshot'), snapshotId: SnapshotId }).strict(),
  z.object({ kind: z.literal('revision'), revision: Revision }).strict(),
]);
export type RollbackTarget = z.infer<typeof RollbackTarget>;

/** A rollback made on main at `baseRevision` (admins only). */
export const RollbackRequest = z
  .object({ baseRevision: Revision, target: RollbackTarget })
  .strict();
export type RollbackRequest = z.infer<typeof RollbackRequest>;

export const RollbackResult = z
  .object({
    /** The new revision the rollback made: history is never rewritten. */
    revision: Revision,
    /** The revision whose state it restored. */
    restoredRevision: Revision,
    /** How many logged operations it undid. */
    undone: z.int().min(1),
  })
  .strict();
export type RollbackResult = z.infer<typeof RollbackResult>;

/** How many operations of one kind a revision has. */
export const KindCount = z.object({ kind: OperationKindName, count: z.int().min(1) }).strict();
export type KindCount = z.infer<typeof KindCount>;

/** One revision of main in the change history. */
export const RevisionSummary = z
  .object({
    revision: z.int().min(1),
    appliedAt: UtcDateTime,
    /** Null when the account was deleted. */
    authorId: UserId.nullable(),
    /** The author's display name when it was applied; null for changes from before P43. */
    authorName: z.string().nullable(),
    /** The approved draft it came from; null for an admin's direct change or a rollback. */
    branchId: BranchId.nullable(),
    branchName: z.string().nullable(),
    /** Its operations, and how many of each kind (in the order of OPERATION_KINDS). */
    operations: z.int().min(1),
    kinds: z.array(KindCount).min(1),
    /** Set when it was a rollback: the revision restored, and the snapshot if it was one. */
    rollback: z
      .object({
        revision: Revision,
        snapshotId: SnapshotId.nullable(),
        snapshotName: z.string().nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type RevisionSummary = z.infer<typeof RevisionSummary>;

export const ChangeHistory = z
  .object({
    /** Newest first, at most maxHistoryRevisionsListed. */
    revisions: z.array(RevisionSummary).max(maxHistoryRevisionsListed),
    /** Ask with `?before=<this>` for the next page; null when there is none. */
    nextBefore: z.int().min(1).nullable(),
  })
  .strict();
export type ChangeHistory = z.infer<typeof ChangeHistory>;

/** The `before` query parameter of the history route: a revision number. */
export const HistoryBeforeParam = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/)
  .transform(Number)
  .pipe(z.int().min(1));

/** One past value of a live cell with history on. */
export const CellHistoryEntry = z.object({ value: CellValue, recordedAt: UtcDateTime }).strict();
export type CellHistoryEntry = z.infer<typeof CellHistoryEntry>;

export const CellValueHistory = z
  .object({
    tableId: TableId,
    cellId: CellId,
    /** Newest first, at most maxCellHistoryEntriesListed. */
    entries: z.array(CellHistoryEntry).max(maxCellHistoryEntriesListed),
  })
  .strict();
export type CellValueHistory = z.infer<typeof CellValueHistory>;
