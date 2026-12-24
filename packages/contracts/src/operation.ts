import { z } from 'zod';
import { CellSchema } from './cell-schema.js';
import { CustomBlock } from './custom-block.js';
import { CellId, ColumnId, CustomBlockId, OperationId, RowId, TableId } from './ids.js';
import { maxRowsPerTable } from './limits.js';
import { CellSettings } from './settings.js';
import { CellStyle } from './style.js';
import { CellValue, UtcDateTime } from './values.js';
import {
  CanvasPosition,
  CanvasSize,
  Cell,
  Column,
  ColumnFormat,
  ColumnType,
  ColumnWidth,
  DisplayName,
  MergedRange,
  Row,
  RowHeight,
  Table,
} from './workbook.js';

/**
 * Every workbook change is an Operation (AGENTS.md invariant 16). Each one carries what it needs
 * to be applied and to be inverted: the state it changes `from` as well as the state it changes
 * `to`, and whatever it removes. Applying checks that `from` still matches the workbook, so an
 * inverse always restores exactly what was there.
 */
const operationBase = {
  /** Supplied by the caller. */
  id: OperationId,
  /** When the change was made, supplied by the caller (never read from a clock). */
  at: UtcDateTime,
};

/** Where a cell is. Cells are sparse: a position without a listed cell is empty. */
export const CellAddress = z
  .object({ tableId: TableId, cellId: CellId, rowId: RowId, columnId: ColumnId })
  .strict();
export type CellAddress = z.infer<typeof CellAddress>;

/**
 * What a cell operation does to the cell's existence:
 * - `existing`: the cell exists before and after;
 * - `create`: the cell does not exist yet (every field reads as empty) and is created with the
 *   address's cell ID;
 * - `remove`: the cell is blank afterwards (Empty value, no schema, settings or style) and is
 *   removed. The inverse of `create`.
 */
export const CellPresence = z.enum(['existing', 'create', 'remove']);
export type CellPresence = z.infer<typeof CellPresence>;

const cellOperation = <K extends string, F extends z.ZodType>(kind: K, field: F) =>
  z
    .object({
      ...operationBase,
      kind: z.literal(kind),
      cell: CellAddress,
      presence: CellPresence,
      from: field,
      to: field,
    })
    .strict();

/** Sets a cell's value. An absent cell's value is Empty. */
export const SetCellValueOperation = cellOperation('setCellValue', CellValue);
/** Sets or clears (null) a cell's schema. */
export const SetCellSchemaOperation = cellOperation('setCellSchema', CellSchema.nullable());
/** Sets or clears (null) a cell's settings. */
export const SetCellSettingsOperation = cellOperation('setCellSettings', CellSettings.nullable());
/** Sets or clears (null) a cell's style layer. */
export const SetCellStyleOperation = cellOperation('setCellStyle', CellStyle.nullable());

/** Position in an ordered list (tables, columns, rows), 0-based. */
const ListIndex = z.int().min(0);

const tableListOperation = <K extends string>(kind: K) =>
  z.object({ ...operationBase, kind: z.literal(kind), table: Table, index: ListIndex }).strict();

/** Inserts a whole table at `index` of the workbook's tables. */
export const AddTableOperation = tableListOperation('addTable');
/** Removes the table at `index`; `table` is its full content, to restore it. */
export const RemoveTableOperation = tableListOperation('removeTable');

const tableChange = <K extends string, F extends z.ZodType>(kind: K, field: F) =>
  z
    .object({ ...operationBase, kind: z.literal(kind), tableId: TableId, from: field, to: field })
    .strict();

export const RenameTableOperation = tableChange('renameTable', DisplayName);
export const MoveTableOperation = tableChange('moveTable', CanvasPosition);
export const ResizeTableOperation = tableChange('resizeTable', CanvasSize);

const columnListOperation = <K extends string>(kind: K) =>
  z
    .object({
      ...operationBase,
      kind: z.literal(kind),
      tableId: TableId,
      column: Column,
      index: ListIndex,
      /** The column's cells. */
      cells: z.array(Cell).max(maxRowsPerTable),
    })
    .strict();

/** Inserts a column (with its cells, usually none) at `index` of the table's columns. */
export const AddColumnOperation = columnListOperation('addColumn');
/** Removes the column at `index` with all of its cells, which it carries to restore them. */
export const RemoveColumnOperation = columnListOperation('removeColumn');

const columnChange = <K extends string, F extends z.ZodType>(kind: K, field: F) =>
  z
    .object({
      ...operationBase,
      kind: z.literal(kind),
      tableId: TableId,
      columnId: ColumnId,
      from: field,
      to: field,
    })
    .strict();

export const RenameColumnOperation = columnChange('renameColumn', DisplayName);
/** Changes the kind of value a column holds. Cell values are kept as they are (no conversion). */
export const ChangeColumnTypeOperation = columnChange('changeColumnType', ColumnType);
export const SetColumnWidthOperation = columnChange('setColumnWidth', ColumnWidth);
/** Sets or clears (null: the type's default format) a column's display format. */
export const SetColumnFormatOperation = columnChange('setColumnFormat', ColumnFormat.nullable());

const rowListOperation = <K extends string>(kind: K) =>
  z
    .object({
      ...operationBase,
      kind: z.literal(kind),
      tableId: TableId,
      row: Row,
      index: ListIndex,
      /** The row's cells. */
      cells: z.array(Cell),
    })
    .strict();

/** Inserts a row (with its cells, usually none) at `index` of the table's rows. */
export const AddRowOperation = rowListOperation('addRow');
/** Removes the row at `index` with all of its cells, which it carries to restore them. */
export const RemoveRowOperation = rowListOperation('removeRow');

const rowChange = <K extends string, F extends z.ZodType>(kind: K, field: F) =>
  z
    .object({
      ...operationBase,
      kind: z.literal(kind),
      tableId: TableId,
      rowId: RowId,
      from: field,
      to: field,
    })
    .strict();

/** Sets or clears (null: the row's number) a row's label. */
export const RenameRowOperation = rowChange('renameRow', DisplayName.nullable());
/** Sets or clears (null: the default height) a row's height in pixels. */
export const SetRowHeightOperation = rowChange('setRowHeight', RowHeight.nullable());

const mergeOperation = <K extends string>(kind: K) =>
  z
    .object({ ...operationBase, kind: z.literal(kind), tableId: TableId, range: MergedRange })
    .strict();

/** Merges a range of cells (see MergedRange for the rules). */
export const MergeCellsOperation = mergeOperation('mergeCells');
/** Removes a merged range; the cells keep their content. */
export const UnmergeCellsOperation = mergeOperation('unmergeCells');

/**
 * Saves a custom block: creates it (`from` null), adds versions to it (`to` keeps every version
 * of `from` unchanged, followed by new ones), or removes it (`to` null). Removing a block, or
 * dropping its last versions (`to` keeps only the first versions of `from`), is allowed only
 * while no cell or other block uses what goes away, as when undoing its creation or a new
 * version.
 */
export const SetCustomBlockOperation = z
  .object({
    ...operationBase,
    kind: z.literal('setCustomBlock'),
    blockId: CustomBlockId,
    from: CustomBlock.nullable(),
    to: CustomBlock.nullable(),
  })
  .strict();

export const Operation = z.discriminatedUnion('kind', [
  SetCellValueOperation,
  SetCellSchemaOperation,
  SetCellSettingsOperation,
  SetCellStyleOperation,
  AddTableOperation,
  RemoveTableOperation,
  RenameTableOperation,
  MoveTableOperation,
  ResizeTableOperation,
  AddColumnOperation,
  RemoveColumnOperation,
  RenameColumnOperation,
  ChangeColumnTypeOperation,
  AddRowOperation,
  RemoveRowOperation,
  RenameRowOperation,
  SetRowHeightOperation,
  SetColumnWidthOperation,
  SetColumnFormatOperation,
  MergeCellsOperation,
  UnmergeCellsOperation,
  SetCustomBlockOperation,
]);
export type Operation = z.infer<typeof Operation>;
export type OperationKind = Operation['kind'];
