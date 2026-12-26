// What an operation touches, as stable keys (P43): the cells whose content it changes and the
// one part of the workbook it targets. Two changes conflict when they touch the same key.
import type { Cell, CellId, ColumnId, Operation, RowId, TableId } from '@livetables/contracts';

/** A grid position, with the ID of the cell there when the operation was made. */
export interface CellPosition {
  readonly tableId: TableId;
  readonly rowId: RowId;
  readonly columnId: ColumnId;
  readonly cellId: CellId;
}

/** The key of a grid position (IDs never contain ':'). */
export const cellKey = (tableId: string, rowId: string, columnId: string): string =>
  `cell:${tableId}:${rowId}:${columnId}`;

const positionOf = (tableId: TableId, cell: Cell): CellPosition => ({
  tableId,
  rowId: cell.rowId,
  columnId: cell.columnId,
  cellId: cell.id,
});

/**
 * The cells an operation changes the content of (value, schema, settings or style), or adds or
 * removes: its own cell, or the cells a table, row or column carries.
 */
export const cellsTouchedBy = (operation: Operation): CellPosition[] => {
  switch (operation.kind) {
    case 'setCellValue':
    case 'setCellSchema':
    case 'setCellSettings':
    case 'setCellStyle':
      return [operation.cell];
    case 'addTable':
    case 'removeTable':
      return operation.table.cells.map((cell) => positionOf(operation.table.id, cell));
    case 'addColumn':
    case 'removeColumn':
    case 'addRow':
    case 'removeRow':
      return operation.cells.map((cell) => positionOf(operation.tableId, cell));
    default:
      return [];
  }
};

/** The one part of the workbook an operation targets. */
export const targetKeyOf = (operation: Operation): string => {
  switch (operation.kind) {
    case 'setCellValue':
    case 'setCellSchema':
    case 'setCellSettings':
    case 'setCellStyle': {
      const { tableId, rowId, columnId } = operation.cell;
      return cellKey(tableId, rowId, columnId);
    }
    case 'addTable':
    case 'removeTable':
      return `table:${operation.table.id}`;
    case 'renameTable':
    case 'moveTable':
    case 'resizeTable':
      return `table:${operation.tableId}`;
    case 'addColumn':
    case 'removeColumn':
      return `column:${operation.tableId}:${operation.column.id}`;
    case 'renameColumn':
    case 'changeColumnType':
    case 'setColumnWidth':
    case 'setColumnFormat':
      return `column:${operation.tableId}:${operation.columnId}`;
    case 'addRow':
    case 'removeRow':
      return `row:${operation.tableId}:${operation.row.id}`;
    case 'renameRow':
    case 'setRowHeight':
      return `row:${operation.tableId}:${operation.rowId}`;
    case 'mergeCells':
    case 'unmergeCells': {
      const { topRowId, leftColumnId, bottomRowId, rightColumnId } = operation.range;
      return `merge:${operation.tableId}:${topRowId}:${leftColumnId}:${bottomRowId}:${rightColumnId}`;
    }
    case 'setCustomBlock':
      return `block:${operation.blockId}`;
  }
};

/** The table an operation is in; null for a custom block. */
export const tableIdOf = (operation: Operation): TableId | null => {
  switch (operation.kind) {
    case 'setCellValue':
    case 'setCellSchema':
    case 'setCellSettings':
    case 'setCellStyle':
      return operation.cell.tableId;
    case 'addTable':
    case 'removeTable':
      return operation.table.id;
    case 'setCustomBlock':
      return null;
    default:
      return operation.tableId;
  }
};

/** Every cell key the operations touch: what main changed, from its operations log. */
export const touchedCellKeys = (operations: readonly Operation[]): Set<string> => {
  const keys = new Set<string>();
  for (const operation of operations) {
    for (const { tableId, rowId, columnId } of cellsTouchedBy(operation)) {
      keys.add(cellKey(tableId, rowId, columnId));
    }
  }
  return keys;
};
