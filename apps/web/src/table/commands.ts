// What the table view's actions do to the workbook, as operations (AGENTS.md invariant 16).
// Pure builders: they read a table model and return checked operations for the store to
// dispatch; they never change anything themselves.
import {
  CellStyle,
  Operation,
  type Cell,
  type CellSettings,
  type CellValue,
  type ColumnType,
  type IdGenerator,
} from '@livetables/contracts';
import { sameValue } from '../grid/cell-text.js';
import { isCovered, mergeAt } from '../grid/merges.js';
import { rangePositions, type Range } from '../grid/selection.js';
import type { CellEdit } from '../grid/types.js';
import type { IdentitySource } from '../workbook/history.js';
import type { TableModel } from './table-model.js';

/** Width of a new column, in px. */
export const NEW_COLUMN_WIDTH = 120;

/** Where new operations and new rows, columns and cells get their IDs and timestamps. */
export interface OperationMaker {
  readonly identity: IdentitySource;
  readonly newId: IdGenerator;
}

const EMPTY: CellValue = { type: 'empty' };

const build = (maker: OperationMaker, data: Record<string, unknown>): Operation =>
  Operation.parse({ ...maker.identity(), ...data });

const addressOf = (model: TableModel, cellId: string, rowId: string, columnId: string) => ({
  tableId: model.table.id,
  cellId,
  rowId,
  columnId,
});

/** Whether a cell holds nothing besides what `except` names (which is about to be cleared). */
const blankBut = (cell: Cell, except: 'value' | 'style'): boolean =>
  (except === 'value' || cell.value.type === 'empty') &&
  cell.schema === undefined &&
  cell.settings === undefined &&
  (except === 'style' || cell.style === undefined);

// ---- cell values and styles --------------------------------------------------------------------

/**
 * Operations for the grid's edits: a value for an empty position creates the cell, and clearing
 * a cell that then holds nothing else removes it (cells are sparse).
 */
export const editOperations = (
  model: TableModel,
  edits: readonly CellEdit[],
  maker: OperationMaker,
): Operation[] =>
  edits.flatMap((edit): Operation[] => {
    const cell = model.cellAt(edit.rowId, edit.columnId);
    if (cell === undefined) {
      if (edit.value.type === 'empty') return [];
      return [
        build(maker, {
          kind: 'setCellValue',
          cell: addressOf(model, maker.newId(), edit.rowId, edit.columnId),
          presence: 'create',
          from: EMPTY,
          to: edit.value,
        }),
      ];
    }
    if (sameValue(cell.value, edit.value)) return [];
    const remove = edit.value.type === 'empty' && blankBut(cell, 'value');
    return [
      build(maker, {
        kind: 'setCellValue',
        cell: addressOf(model, cell.id, edit.rowId, edit.columnId),
        presence: remove ? 'remove' : 'existing',
        from: cell.value,
        to: edit.value,
      }),
    ];
  });

/** The style options the table view offers; for each, undefined leaves it and null clears it. */
export interface StyleChange {
  readonly backgroundColor?: string | null;
  readonly border?: NonNullable<CellStyle['border']> | null;
  readonly radius?: NonNullable<CellStyle['radius']> | null;
  readonly font?: NonNullable<CellStyle['font']> | null;
}

const STYLE_KEYS = ['backgroundColor', 'border', 'radius', 'font'] as const;

/** A style with a change applied (checked by the contracts); null when nothing is left. */
export const changedStyle = (
  style: CellStyle | undefined,
  change: StyleChange,
): CellStyle | null => {
  const next: Record<string, unknown> = { ...style };
  for (const name of STYLE_KEYS) {
    const value = change[name];
    if (value === null) delete next[name];
    else if (value !== undefined) next[name] = value;
  }
  return Object.keys(next).length === 0 ? null : CellStyle.parse(next);
};

/** Operations that apply a style change to every cell of a range (not the covered ones). */
export const styleOperations = (
  model: TableModel,
  range: Range,
  change: StyleChange,
  maker: OperationMaker,
): Operation[] => {
  const operations: Operation[] = [];
  for (const { row, col } of rangePositions(range)) {
    const rowId = model.rows[row]?.id;
    const columnId = model.columns[col]?.id;
    if (rowId === undefined || columnId === undefined || isCovered(model.merges, row, col)) {
      continue;
    }
    const cell = model.cellAt(rowId, columnId);
    const from = cell?.style ?? null;
    const to = changedStyle(cell?.style, change);
    if (sameValue(from, to)) continue;
    const presence =
      cell === undefined
        ? 'create'
        : to === null && blankBut(cell, 'style')
          ? 'remove'
          : 'existing';
    operations.push(
      build(maker, {
        kind: 'setCellStyle',
        cell: addressOf(model, cell?.id ?? maker.newId(), rowId, columnId),
        presence,
        from,
        to,
      }),
    );
  }
  return operations;
};

/**
 * The operation that stores new settings of an existing cell (schedule, pause, trigger and change
 * threshold), or undefined when there is no cell there or nothing changes.
 */
export const setCellSettings = (
  model: TableModel,
  rowId: string,
  columnId: string,
  settings: CellSettings,
  maker: OperationMaker,
): Operation | undefined => {
  const cell = model.cellAt(rowId, columnId);
  if (cell === undefined || sameValue(cell.settings ?? null, settings)) return undefined;
  return build(maker, {
    kind: 'setCellSettings',
    cell: addressOf(model, cell.id, rowId, columnId),
    presence: 'existing',
    from: cell.settings ?? null,
    to: settings,
  });
};

// ---- rows -----------------------------------------------------------------------------------------

/** A new empty row at `index` (0 inserts before the first row). */
export const insertRow = (model: TableModel, index: number, maker: OperationMaker): Operation =>
  build(maker, {
    kind: 'addRow',
    tableId: model.table.id,
    row: { id: maker.newId() },
    index,
    cells: [],
  });

/** Deletes the row at `index` with its cells; undefined when there is none. */
export const deleteRow = (
  model: TableModel,
  index: number,
  maker: OperationMaker,
): Operation | undefined => {
  const row = model.table.rows[index];
  if (row === undefined) return undefined;
  return build(maker, {
    kind: 'removeRow',
    tableId: model.table.id,
    row,
    index,
    cells: model.table.cells.filter((cell) => cell.rowId === row.id),
  });
};

/** Names a row; null goes back to its number. */
export const renameRow = (
  model: TableModel,
  index: number,
  name: string | null,
  maker: OperationMaker,
): Operation | undefined => {
  const row = model.table.rows[index];
  if (row === undefined) return undefined;
  return build(maker, {
    kind: 'renameRow',
    tableId: model.table.id,
    rowId: row.id,
    from: row.name ?? null,
    to: name,
  });
};

/** Sets a row's height in px; null goes back to the default height. */
export const setRowHeight = (
  model: TableModel,
  index: number,
  height: number | null,
  maker: OperationMaker,
): Operation | undefined => {
  const row = model.table.rows[index];
  if (row === undefined) return undefined;
  return build(maker, {
    kind: 'setRowHeight',
    tableId: model.table.id,
    rowId: row.id,
    from: row.height ?? null,
    to: height,
  });
};

// ---- columns --------------------------------------------------------------------------------------

/** A new empty column at `index`. */
export const insertColumn = (
  model: TableModel,
  index: number,
  name: string,
  type: ColumnType,
  maker: OperationMaker,
): Operation =>
  build(maker, {
    kind: 'addColumn',
    tableId: model.table.id,
    column: { id: maker.newId(), name, type, width: NEW_COLUMN_WIDTH },
    index,
    cells: [],
  });

/** Deletes the column at `index` with its cells; undefined when there is none. */
export const deleteColumn = (
  model: TableModel,
  index: number,
  maker: OperationMaker,
): Operation | undefined => {
  const column = model.table.columns[index];
  if (column === undefined) return undefined;
  return build(maker, {
    kind: 'removeColumn',
    tableId: model.table.id,
    column,
    index,
    cells: model.table.cells.filter((cell) => cell.columnId === column.id),
  });
};

/** A change of one column field, recording its current value as `from`. */
const columnChange = (
  model: TableModel,
  index: number,
  kind: 'renameColumn' | 'changeColumnType' | 'setColumnWidth' | 'setColumnFormat',
  to: unknown,
  maker: OperationMaker,
): Operation | undefined => {
  const column = model.table.columns[index];
  if (column === undefined) return undefined;
  const from = {
    renameColumn: column.name,
    changeColumnType: column.type,
    setColumnWidth: column.width,
    setColumnFormat: column.format ?? null,
  }[kind];
  return build(maker, { kind, tableId: model.table.id, columnId: column.id, from, to });
};

export const renameColumn = (
  model: TableModel,
  index: number,
  name: string,
  maker: OperationMaker,
): Operation | undefined => columnChange(model, index, 'renameColumn', name, maker);

/** Changes the kind of values a column holds; stored values are kept as they are. */
export const changeColumnType = (
  model: TableModel,
  index: number,
  type: ColumnType,
  maker: OperationMaker,
): Operation | undefined => columnChange(model, index, 'changeColumnType', type, maker);

export const setColumnWidth = (
  model: TableModel,
  index: number,
  width: number,
  maker: OperationMaker,
): Operation | undefined => columnChange(model, index, 'setColumnWidth', width, maker);

/** Sets a column's display format; null goes back to the type's default. */
export const setColumnFormat = (
  model: TableModel,
  index: number,
  format: string | null,
  maker: OperationMaker,
): Operation | undefined => columnChange(model, index, 'setColumnFormat', format, maker);

/** How many stored values of a column are not of `type` (empty cells match every type). */
export const mismatchedValues = (model: TableModel, index: number, type: ColumnType): number => {
  const column = model.table.columns[index];
  if (column === undefined) return 0;
  return model.table.cells.filter(
    (cell) =>
      cell.columnId === column.id && cell.value.type !== 'empty' && cell.value.type !== type,
  ).length;
};

// ---- merges ---------------------------------------------------------------------------------------

/** Merges a range of cells (the engine refuses ranges with schemas or hidden values). */
export const mergeRange = (
  model: TableModel,
  range: Range,
  maker: OperationMaker,
): Operation | undefined => {
  const top = model.rows[range.top]?.id;
  const bottom = model.rows[range.bottom]?.id;
  const left = model.columns[range.left]?.id;
  const right = model.columns[range.right]?.id;
  if (top === undefined || bottom === undefined || left === undefined || right === undefined) {
    return undefined;
  }
  return build(maker, {
    kind: 'mergeCells',
    tableId: model.table.id,
    range: { topRowId: top, leftColumnId: left, bottomRowId: bottom, rightColumnId: right },
  });
};

/** Unmerges the merge a position is in; undefined when it is in none. */
export const unmergeAt = (
  model: TableModel,
  row: number,
  col: number,
  maker: OperationMaker,
): Operation | undefined => {
  const merge = mergeAt(model.merges, row, col);
  if (merge === undefined) return undefined;
  const range = model.mergedRanges[model.merges.indexOf(merge)];
  if (range === undefined) return undefined;
  return build(maker, { kind: 'unmergeCells', tableId: model.table.id, range });
};
