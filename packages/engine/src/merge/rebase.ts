// Rebasing a draft's operation onto main as it is now (P43, "keep the draft"): the same change,
// with the `from` state (and whatever it carries to restore) read from the current workbook, so
// applyOperation accepts it. Pure: the workbook is never mutated.
import type {
  Cell,
  CellId,
  CellPresence,
  CellValue,
  Operation,
  Table,
  Workbook,
} from '@livetables/contracts';
import { sameData } from '../operations/same-data.js';

export type Rebased =
  | { readonly kind: 'operation'; readonly operation: Operation }
  /** The workbook already is as the operation would leave it. */
  | { readonly kind: 'noop' }
  /** What the operation changes no longer exists, or its ID is taken. */
  | { readonly kind: 'impossible' };

const IMPOSSIBLE: Rebased = { kind: 'impossible' };
const EMPTY: CellValue = { type: 'empty' };
const NOOP: Rebased = { kind: 'noop' };

const tableOf = (workbook: Workbook, tableId: string): Table | undefined =>
  workbook.tables.find((table) => table.id === tableId);

const cellAt = (table: Table, rowId: string, columnId: string): Cell | undefined =>
  table.cells.find((cell) => cell.rowId === rowId && cell.columnId === columnId);

const cellIdTaken = (workbook: Workbook, cellId: string): boolean =>
  workbook.tables.some((table) => table.cells.some((cell) => cell.id === cellId));

type CellOperation = Extract<
  Operation,
  { kind: 'setCellValue' | 'setCellSchema' | 'setCellSettings' | 'setCellStyle' }
>;

/**
 * The operation with its address, presence and `from` replaced: `from` is the field it sets,
 * read from `cell` (absent: the field of a cell that does not exist).
 */
const withState = (
  operation: CellOperation,
  cellId: CellId,
  presence: CellPresence,
  cell: Cell | undefined,
): Operation => {
  const address = { ...operation.cell, cellId };
  switch (operation.kind) {
    case 'setCellValue':
      return { ...operation, cell: address, presence, from: cell?.value ?? EMPTY };
    case 'setCellSchema':
      return { ...operation, cell: address, presence, from: cell?.schema ?? null };
    case 'setCellSettings':
      return { ...operation, cell: address, presence, from: cell?.settings ?? null };
    case 'setCellStyle':
      return { ...operation, cell: address, presence, from: cell?.style ?? null };
  }
};

/** Whether the operation would leave the field as it is in `cell`. */
const unchanged = (operation: CellOperation, cell: Cell | undefined): boolean => {
  const rebased = withState(operation, operation.cell.cellId, 'existing', cell);
  return 'from' in rebased && sameData(rebased.from, operation.to);
};

/** Whether a cell would be blank (and is removed) once the operation set its field. */
const blankAfter = (operation: CellOperation, cell: Cell): boolean => {
  const value = operation.kind === 'setCellValue' ? operation.to : cell.value;
  const schema = operation.kind === 'setCellSchema' ? operation.to : (cell.schema ?? null);
  const settings = operation.kind === 'setCellSettings' ? operation.to : (cell.settings ?? null);
  const style = operation.kind === 'setCellStyle' ? operation.to : (cell.style ?? null);
  return value.type === 'empty' && schema === null && settings === null && style === null;
};

const isBlankField = (operation: CellOperation): boolean =>
  operation.kind === 'setCellValue' ? operation.to.type === 'empty' : operation.to === null;

const rebaseCell = (workbook: Workbook, operation: CellOperation): Rebased => {
  const { tableId, rowId, columnId } = operation.cell;
  const table = tableOf(workbook, tableId);
  if (table === undefined) return IMPOSSIBLE;
  if (!table.rows.some((row) => row.id === rowId)) return IMPOSSIBLE;
  if (!table.columns.some((column) => column.id === columnId)) return IMPOSSIBLE;
  const current = cellAt(table, rowId, columnId);
  if (unchanged(operation, current)) return NOOP;
  if (current === undefined) {
    if (isBlankField(operation)) return NOOP;
    if (cellIdTaken(workbook, operation.cell.cellId)) return IMPOSSIBLE;
    return {
      kind: 'operation',
      operation: withState(operation, operation.cell.cellId, 'create', undefined),
    };
  }
  const presence = blankAfter(operation, current) ? 'remove' : 'existing';
  return { kind: 'operation', operation: withState(operation, current.id, presence, current) };
};

/** The operation, or nothing to do when it would change nothing. */
const unlessSame = (operation: Operation & { readonly from: unknown; readonly to: unknown }) =>
  sameData(operation.from, operation.to) ? NOOP : { kind: 'operation' as const, operation };

/**
 * The operation as it applies to `workbook` now. The caller applies it (applyOperation still
 * checks every rule, such as merges) and treats a failure as impossible.
 */
export const rebaseOperation = (workbook: Workbook, operation: Operation): Rebased => {
  switch (operation.kind) {
    case 'setCellValue':
    case 'setCellSchema':
    case 'setCellSettings':
    case 'setCellStyle':
      return rebaseCell(workbook, operation);
    case 'addTable': {
      if (tableOf(workbook, operation.table.id) !== undefined) return IMPOSSIBLE;
      const index = Math.min(operation.index, workbook.tables.length);
      return { kind: 'operation', operation: { ...operation, index } };
    }
    case 'removeTable': {
      const index = workbook.tables.findIndex((table) => table.id === operation.table.id);
      const table = workbook.tables[index];
      if (table === undefined) return NOOP;
      return { kind: 'operation', operation: { ...operation, table, index } };
    }
    case 'renameTable':
    case 'moveTable':
    case 'resizeTable': {
      const table = tableOf(workbook, operation.tableId);
      if (table === undefined) return IMPOSSIBLE;
      if (operation.kind === 'renameTable') return unlessSame({ ...operation, from: table.name });
      if (operation.kind === 'moveTable') return unlessSame({ ...operation, from: table.position });
      return unlessSame({ ...operation, from: table.size });
    }
    case 'addColumn':
    case 'addRow': {
      const table = tableOf(workbook, operation.tableId);
      if (table === undefined) return IMPOSSIBLE;
      const isColumn = operation.kind === 'addColumn';
      const id = isColumn ? operation.column.id : operation.row.id;
      const list: readonly { readonly id: string }[] = isColumn ? table.columns : table.rows;
      if (list.some((item) => item.id === id)) return IMPOSSIBLE;
      const others = new Set(
        (isColumn ? table.rows : table.columns).map((item: { readonly id: string }) => item.id),
      );
      const cells = operation.cells.filter((cell) =>
        others.has(isColumn ? cell.rowId : cell.columnId),
      );
      const index = Math.min(operation.index, list.length);
      return { kind: 'operation', operation: { ...operation, index, cells } };
    }
    case 'removeColumn':
    case 'removeRow': {
      const table = tableOf(workbook, operation.tableId);
      if (table === undefined) return NOOP;
      if (operation.kind === 'removeColumn') {
        const index = table.columns.findIndex((column) => column.id === operation.column.id);
        const column = table.columns[index];
        if (column === undefined) return NOOP;
        const cells = table.cells.filter((cell) => cell.columnId === column.id);
        return { kind: 'operation', operation: { ...operation, column, index, cells } };
      }
      const index = table.rows.findIndex((row) => row.id === operation.row.id);
      const row = table.rows[index];
      if (row === undefined) return NOOP;
      const cells = table.cells.filter((cell) => cell.rowId === row.id);
      return { kind: 'operation', operation: { ...operation, row, index, cells } };
    }
    case 'renameColumn':
    case 'changeColumnType':
    case 'setColumnWidth':
    case 'setColumnFormat': {
      const column = tableOf(workbook, operation.tableId)?.columns.find(
        (candidate) => candidate.id === operation.columnId,
      );
      if (column === undefined) return IMPOSSIBLE;
      if (operation.kind === 'renameColumn') return unlessSame({ ...operation, from: column.name });
      if (operation.kind === 'changeColumnType') {
        return unlessSame({ ...operation, from: column.type });
      }
      if (operation.kind === 'setColumnWidth') {
        return unlessSame({ ...operation, from: column.width });
      }
      return unlessSame({ ...operation, from: column.format ?? null });
    }
    case 'renameRow':
    case 'setRowHeight': {
      const row = tableOf(workbook, operation.tableId)?.rows.find(
        (candidate) => candidate.id === operation.rowId,
      );
      if (row === undefined) return IMPOSSIBLE;
      return operation.kind === 'renameRow'
        ? unlessSame({ ...operation, from: row.name ?? null })
        : unlessSame({ ...operation, from: row.height ?? null });
    }
    case 'mergeCells':
    case 'unmergeCells': {
      const table = tableOf(workbook, operation.tableId);
      const present = (table?.merges ?? []).some((range) => sameData(range, operation.range));
      if (operation.kind === 'unmergeCells')
        return present ? { kind: 'operation', operation } : NOOP;
      if (table === undefined) return IMPOSSIBLE;
      return present ? NOOP : { kind: 'operation', operation };
    }
    case 'setCustomBlock': {
      const current =
        (workbook.customBlocks ?? []).find((block) => block.id === operation.blockId) ?? null;
      return unlessSame({ ...operation, from: current });
    }
  }
};
