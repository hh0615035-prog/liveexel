// What the canvas's actions do to the workbook, as operations (AGENTS.md invariant 16): add,
// rename, move and delete tables. Pure builders: they read the workbook and return checked
// operations for the store to dispatch.
import { Operation, Table, type Workbook } from '@livetables/contracts';
import { NEW_COLUMN_WIDTH, type OperationMaker } from '../table/commands.js';
import type { Point, Size } from './viewport.js';

/** Columns and rows of a new table: a small empty grid to type into. */
export const NEW_TABLE_COLUMNS = 3;
export const NEW_TABLE_ROWS = 10;
/** Canvas size of a new table: its grid (row numbers, three columns, ten rows) and header. */
export const NEW_TABLE_SIZE: Size = { width: 440, height: 400 };

const build = (maker: OperationMaker, data: Record<string, unknown>): Operation =>
  Operation.parse({ ...maker.identity(), ...data });

/**
 * The first "Table N" name no table has yet, counting from the number of tables plus one.
 * `nameFor` writes the name for a number in the user's language.
 */
export const nextTableName = (workbook: Workbook, nameFor: (number: number) => string): string => {
  const taken = new Set(workbook.tables.map((table) => table.name));
  let number = workbook.tables.length + 1;
  while (taken.has(nameFor(number))) number += 1;
  return nameFor(number);
};

/** A new empty table: text columns named by `columnName`, empty rows, no cells. */
export const newTable = (
  name: string,
  position: Point,
  maker: OperationMaker,
  columnName: (number: number) => string,
): Table =>
  Table.parse({
    id: maker.newId(),
    name,
    position: { x: position.x, y: position.y },
    size: NEW_TABLE_SIZE,
    columns: Array.from({ length: NEW_TABLE_COLUMNS }, (_, index) => ({
      id: maker.newId(),
      name: columnName(index + 1),
      type: 'text',
      width: NEW_COLUMN_WIDTH,
    })),
    rows: Array.from({ length: NEW_TABLE_ROWS }, () => ({ id: maker.newId() })),
    cells: [],
  });

/** Adds a table after the others. */
export const addTable = (workbook: Workbook, table: Table, maker: OperationMaker): Operation =>
  build(maker, { kind: 'addTable', table, index: workbook.tables.length });

const tableIndex = (workbook: Workbook, tableId: string): number =>
  workbook.tables.findIndex((table) => table.id === tableId);

/** Deletes a table with everything in it; undefined when there is none. */
export const removeTable = (
  workbook: Workbook,
  tableId: string,
  maker: OperationMaker,
): Operation | undefined => {
  const index = tableIndex(workbook, tableId);
  const table = workbook.tables[index];
  if (table === undefined) return undefined;
  return build(maker, { kind: 'removeTable', table, index });
};

/** Renames a table; undefined when there is none or the name is the same. */
export const renameTable = (
  workbook: Workbook,
  tableId: string,
  name: string,
  maker: OperationMaker,
): Operation | undefined => {
  const table = workbook.tables[tableIndex(workbook, tableId)];
  if (table === undefined || table.name === name) return undefined;
  return build(maker, { kind: 'renameTable', tableId, from: table.name, to: name });
};

/** Moves a table to a canvas position; undefined when there is none or it is already there. */
export const moveTable = (
  workbook: Workbook,
  tableId: string,
  to: Point,
  maker: OperationMaker,
): Operation | undefined => {
  const table = workbook.tables[tableIndex(workbook, tableId)];
  if (table === undefined) return undefined;
  const { x, y } = table.position;
  if (x === to.x && y === to.y) return undefined;
  return build(maker, { kind: 'moveTable', tableId, from: { x, y }, to: { x: to.x, y: to.y } });
};
