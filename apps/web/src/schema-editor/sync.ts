// The split view keeps the table and the schema selections in step: a cell selected in the table
// selects the blocks that read or target it, and a block that points at a cell selects that cell.
import type { CellSchema, Workbook } from '@livetables/contracts';
import { cellIdAt, cellPlaces, type CellPlace, type CellPosition } from '../canvas/flow.js';
import { nodesReferencing, referenceOf } from './graph.js';

/** The blocks that read or target the cell at a position (none for a position with no cell). */
export const nodesForCell = (
  schema: CellSchema,
  workbook: Workbook,
  position: CellPosition,
): string[] => {
  const cellId = cellIdAt(workbook, position);
  return cellId === undefined ? [] : nodesReferencing(schema, cellId);
};

/** The cell to select for a block selection: the one cell the only selected block points at. */
export const cellForNodes = (
  schema: CellSchema,
  workbook: Workbook,
  selected: ReadonlySet<string>,
): CellPlace | undefined => {
  if (selected.size !== 1) return undefined;
  const node = schema.nodes.find((candidate) => selected.has(candidate.id));
  const reference = node === undefined ? undefined : referenceOf(node);
  return reference === undefined ? undefined : cellPlaces(workbook).get(reference.id);
};

/** Row and column indexes of a position in its table; undefined when it is gone. */
export const indexesOf = (
  workbook: Workbook,
  position: CellPosition,
): { readonly row: number; readonly col: number } | undefined => {
  const table = workbook.tables.find((candidate) => candidate.id === position.tableId);
  const row = table?.rows.findIndex((candidate) => candidate.id === position.rowId) ?? -1;
  const col = table?.columns.findIndex((candidate) => candidate.id === position.columnId) ?? -1;
  return row === -1 || col === -1 ? undefined : { row, col };
};
