// The cells whose value an operation changes, creates or deletes: what a recompute after the
// operation must start from. Styles, settings, names, positions, sizes, widths, row heights,
// formats, merges, column types and custom blocks never change a stored value, so they start no
// recompute.
import type { CellId, Operation } from '@livetables/contracts';
import { compareIds } from '../graph/dependency-graph.js';

const ids = (cells: readonly { readonly id: CellId }[]): CellId[] => cells.map((cell) => cell.id);

/** Changed cell IDs, sorted and without repeats. The operation must be a valid Operation. */
export const changedCellsOf = (operation: Operation): readonly CellId[] => {
  let changed: CellId[];
  switch (operation.kind) {
    case 'setCellValue':
    case 'setCellSchema':
      changed = [operation.cell.cellId];
      break;
    case 'addTable':
    case 'removeTable':
      changed = ids(operation.table.cells);
      break;
    case 'addColumn':
    case 'removeColumn':
    case 'addRow':
    case 'removeRow':
      changed = ids(operation.cells);
      break;
    // setCustomBlock: saved versions never change and only unused ones go, so no value changes.
    case 'setCellSettings':
    case 'setCellStyle':
    case 'renameTable':
    case 'moveTable':
    case 'resizeTable':
    case 'renameColumn':
    case 'changeColumnType':
    case 'setColumnWidth':
    case 'setColumnFormat':
    case 'renameRow':
    case 'setRowHeight':
    case 'mergeCells':
    case 'unmergeCells':
    case 'setCustomBlock':
      changed = [];
      break;
  }
  return [...new Set(changed)].sort(compareIds);
};
