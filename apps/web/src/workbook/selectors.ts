// Selectors: read parts of the store's state. They return objects held by the state (never new
// ones), so React components re-render only when the selected part changes.
import type { Cell, CellId, CustomBlock, Table, TableId, Workbook } from '@livetables/contracts';
import type { WorkbookHistory } from './history.js';

export const selectWorkbook = (state: WorkbookHistory): Workbook => state.workbook;

export const selectWorkbookName = (state: WorkbookHistory): string => state.workbook.name;

export const selectTables = (state: WorkbookHistory): readonly Table[] => state.workbook.tables;

const NO_BLOCKS: readonly CustomBlock[] = [];

/** The workbook's custom blocks, in the order they were saved. */
export const selectCustomBlocks = (state: WorkbookHistory): readonly CustomBlock[] =>
  state.workbook.customBlocks ?? NO_BLOCKS;

export const selectCanUndo = (state: WorkbookHistory): boolean => state.undo.length > 0;

export const selectCanRedo = (state: WorkbookHistory): boolean => state.redo.length > 0;

/** The table with this ID, or undefined. */
export const selectTable =
  (tableId: TableId) =>
  (state: WorkbookHistory): Table | undefined =>
    state.workbook.tables.find((table) => table.id === tableId);

/** The cell with this ID in any table, or undefined (cells are sparse: empty ones are absent). */
export const selectCell =
  (cellId: CellId) =>
  (state: WorkbookHistory): Cell | undefined => {
    for (const table of state.workbook.tables) {
      const cell = table.cells.find((candidate) => candidate.id === cellId);
      if (cell !== undefined) return cell;
    }
    return undefined;
  };
