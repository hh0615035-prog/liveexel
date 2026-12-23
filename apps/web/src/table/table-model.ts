// A workbook table as the grid sees it: columns, rows, cells by position and merges by index.
// Built once per table object (tables in the store are frozen and replaced when they change).
import type { Cell, CellStyle, CellValue, MergedRange, Table } from '@livetables/contracts';
import type { Range } from '../grid/selection.js';
import type { GridColumn, GridRow, MarkAt, StyleAt, ValueAt } from '../grid/types.js';
import { markOf, type EvaluationView } from '../evaluation/view.js';

export interface TableModel {
  readonly table: Table;
  readonly columns: readonly GridColumn[];
  readonly rows: readonly GridRow[];
  /** Merged ranges by position, in the table's merge order. */
  readonly merges: readonly Range[];
  /** The table's merged ranges, by the same index as `merges`. */
  readonly mergedRanges: readonly MergedRange[];
  /** The cell at a row and column, if one exists (cells are sparse). */
  readonly cellAt: (rowId: string, columnId: string) => Cell | undefined;
  readonly valueAt: (rowId: string, columnId: string) => CellValue;
  readonly styleAt: (rowId: string, columnId: string) => CellStyle | undefined;
  readonly rowIndex: ReadonlyMap<string, number>;
  readonly columnIndex: ReadonlyMap<string, number>;
}

const EMPTY: CellValue = { type: 'empty' };
const key = (rowId: string, columnId: string): string => `${rowId}\u0000${columnId}`;

const models = new WeakMap<Table, TableModel>();

/** The grid's view of a table (cached per table object). */
export const tableModelOf = (table: Table): TableModel => {
  const cached = models.get(table);
  if (cached !== undefined) return cached;
  const cells = new Map(table.cells.map((cell) => [key(cell.rowId, cell.columnId), cell]));
  const rowIndex = new Map(table.rows.map((row, index) => [String(row.id), index]));
  const columnIndex = new Map(table.columns.map((column, index) => [String(column.id), index]));
  const mergedRanges: MergedRange[] = [];
  const merges: Range[] = [];
  for (const range of table.merges ?? []) {
    const top = rowIndex.get(range.topRowId);
    const bottom = rowIndex.get(range.bottomRowId);
    const left = columnIndex.get(range.leftColumnId);
    const right = columnIndex.get(range.rightColumnId);
    if (top === undefined || bottom === undefined || left === undefined || right === undefined) {
      continue;
    }
    mergedRanges.push(range);
    merges.push({ top, left, bottom, right });
  }
  const cellAt = (rowId: string, columnId: string) => cells.get(key(rowId, columnId));
  const model: TableModel = {
    table,
    columns: table.columns.map((column) => ({
      id: column.id,
      name: column.name,
      type: column.type,
      width: column.width,
      ...(column.format === undefined ? {} : { format: column.format }),
    })),
    rows: table.rows.map((row) => ({
      id: row.id,
      ...(row.height === undefined ? {} : { height: row.height }),
      ...(row.name === undefined ? {} : { name: row.name }),
    })),
    merges,
    mergedRanges,
    cellAt,
    valueAt: (rowId, columnId) => cellAt(rowId, columnId)?.value ?? EMPTY,
    styleAt: (rowId, columnId) => cellAt(rowId, columnId)?.style,
    rowIndex,
    columnIndex,
  };
  models.set(table, model);
  return model;
};

/** A table's cells as the grid shows them, with the evaluation over the stored values. */
export interface EvaluatedCells {
  readonly valueAt: ValueAt;
  readonly styleAt: StyleAt;
  readonly markAt: MarkAt;
}

/**
 * The evaluation's values, effect styles and marks over the table's stored cells. Effect styles
 * set properties over the cell's own style. A cell the evaluation does not know shows as stored.
 */
export const evaluatedCells = (model: TableModel, view: EvaluationView): EvaluatedCells => {
  const runtimeAt = (rowId: string, columnId: string) => {
    const cell = model.cellAt(rowId, columnId);
    return cell === undefined ? undefined : view.cells.get(cell.id);
  };
  return {
    valueAt: (rowId, columnId) =>
      runtimeAt(rowId, columnId)?.value ?? model.valueAt(rowId, columnId),
    styleAt: (rowId, columnId) => {
      const stored = model.styleAt(rowId, columnId);
      const effect = runtimeAt(rowId, columnId)?.style;
      return effect === undefined ? stored : { ...stored, ...effect };
    },
    markAt: (rowId, columnId) => {
      const cell = model.cellAt(rowId, columnId);
      return cell === undefined ? undefined : markOf(view, cell.id);
    },
  };
};
