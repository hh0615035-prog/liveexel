import { z } from 'zod';
import { CellId, ColumnId, RowId, TableId, WorkbookId } from './ids.js';
import { maxNameLength } from './limits.js';

/**
 * Display label shown for a reference. It is display-only: the reference resolves by `id`,
 * so renaming the target never breaks it, and the label may simply be stale.
 */
export const ReferenceLabel = z.string().max(maxNameLength);

export const WorkbookReference = z
  .object({ kind: z.literal('workbook'), id: WorkbookId, label: ReferenceLabel })
  .strict();
export const TableReference = z
  .object({ kind: z.literal('table'), id: TableId, label: ReferenceLabel })
  .strict();
export const ColumnReference = z
  .object({ kind: z.literal('column'), id: ColumnId, label: ReferenceLabel })
  .strict();
export const RowReference = z
  .object({ kind: z.literal('row'), id: RowId, label: ReferenceLabel })
  .strict();
export const CellReference = z
  .object({ kind: z.literal('cell'), id: CellId, label: ReferenceLabel })
  .strict();
export type CellReference = z.infer<typeof CellReference>;

/** Points at something by stable ID and carries a separate display label. */
export const Reference = z.discriminatedUnion('kind', [
  WorkbookReference,
  TableReference,
  ColumnReference,
  RowReference,
  CellReference,
]);
export type Reference = z.infer<typeof Reference>;
