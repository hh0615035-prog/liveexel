import { z } from 'zod';
import { CellSchema } from './cell-schema.js';
import { CustomBlock } from './custom-block.js';
import { CellId, ColumnId, RowId, TableId, WorkbookId, WorkspaceId } from './ids.js';
import { maxCustomBlocksPerWorkbook, maxNameLength, maxRowsPerTable } from './limits.js';
import { CellSettings } from './settings.js';
import { CellStyle } from './style.js';
import { CellValue, ValueKind } from './values.js';

/** Data format version of a workbook. Bump it only together with a migration. */
export const WORKBOOK_SCHEMA_VERSION = 1;

export const DisplayName = z.string().min(1).max(maxNameLength);

/** Position on the 2D canvas, in canvas units. May be negative. */
export const CanvasPosition = z.object({ x: z.number(), y: z.number() }).strict();
export type CanvasPosition = z.infer<typeof CanvasPosition>;

/** Size on the 2D canvas, in canvas units. */
export const CanvasSize = z
  .object({ width: z.number().positive(), height: z.number().positive() })
  .strict();
export type CanvasSize = z.infer<typeof CanvasSize>;

/** The kind of value a column holds. */
export const ColumnType = ValueKind.exclude(['empty']);
export type ColumnType = z.infer<typeof ColumnType>;

/** Column width in pixels. */
export const ColumnWidth = z.number().positive();

/** Display format pattern, e.g. "0.00" or "yyyy-MM-dd". */
export const ColumnFormat = z.string().max(maxNameLength);

export const Column = z
  .object({
    id: ColumnId,
    name: DisplayName,
    type: ColumnType,
    width: ColumnWidth,
    /** Absent: the type's default format. */
    format: ColumnFormat.optional(),
  })
  .strict();
export type Column = z.infer<typeof Column>;

/** Row height in pixels. */
export const RowHeight = z.number().positive();

export const Row = z
  .object({
    id: RowId,
    /** Height in pixels. Absent: the default height. */
    height: RowHeight.optional(),
    /** Label shown in the row header. Absent: the row's number (rows saved before names existed). */
    name: DisplayName.optional(),
  })
  .strict();
export type Row = z.infer<typeof Row>;

/** One grid position (row × column) with a value and an optional schema. */
export const Cell = z
  .object({
    id: CellId,
    rowId: RowId,
    columnId: ColumnId,
    value: CellValue,
    schema: CellSchema.optional(),
    settings: CellSettings.optional(),
    /** Style layer, separate from the value. */
    style: CellStyle.optional(),
  })
  .strict();
export type Cell = z.infer<typeof Cell>;

/**
 * A rectangle of merged cells, from its top row and left column to its bottom row and right
 * column (inclusive, by the table's row and column order). The top-left cell, the anchor, shows
 * the value; the other cells are covered. Merges are static: no cell inside one has a schema,
 * and covered cells stay empty.
 */
export const MergedRange = z
  .object({ topRowId: RowId, leftColumnId: ColumnId, bottomRowId: RowId, rightColumnId: ColumnId })
  .strict();
export type MergedRange = z.infer<typeof MergedRange>;

/** A grid placed at an x,y position on the 2D canvas. Cells not listed are empty. */
export const Table = z
  .object({
    id: TableId,
    name: DisplayName,
    position: CanvasPosition,
    size: CanvasSize,
    columns: z.array(Column),
    rows: z.array(Row).max(maxRowsPerTable),
    cells: z.array(Cell),
    /** Merged cell ranges. Absent: none (workbooks saved before merging existed). */
    merges: z.array(MergedRange).optional(),
  })
  .strict();
export type Table = z.infer<typeof Table>;

export const Workbook = z
  .object({
    id: WorkbookId,
    workspaceId: WorkspaceId,
    name: DisplayName,
    /** Data format version (see migrations). Not the concurrency counter. */
    schemaVersion: z.literal(WORKBOOK_SCHEMA_VERSION),
    /** Concurrency counter, increased on every saved change. Not the data format version. */
    revision: z.int().min(0),
    tables: z.array(Table),
    /** Saved custom blocks. Absent: none (workbooks saved before custom blocks existed). */
    customBlocks: z.array(CustomBlock).max(maxCustomBlocksPerWorkbook).optional(),
  })
  .strict();
export type Workbook = z.infer<typeof Workbook>;
