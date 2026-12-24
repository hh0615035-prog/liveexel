// applyOperation: the only way a workbook changes (AGENTS.md invariant 16). Pure: returns a new
// workbook and never mutates its arguments; unchanged tables, rows and cells are shared. An
// operation that would break a rule, or that was made for another state of the workbook,
// returns a typed error instead of applying.
import {
  Operation,
  findBlockVersion,
  maxCustomBlocksPerWorkbook,
  maxRowsPerTable,
  type Cell,
  type CellSchema,
  type ColumnId,
  type CustomBlock,
  type MergedRange,
  type RowId,
  type Table,
  type Workbook,
} from '@livetables/contracts';
import { EMPTY } from '../blocks/values.js';
import { blockUserOf, blockUsesOf, customBlockProblem } from '../schema/custom-blocks.js';
import { sameData } from './same-data.js';
import type { ApplyResult, OperationError } from './types.js';

/** Thrown inside this module only; applyOperation turns it into a result. */
class OperationFailure extends Error {
  constructor(readonly error: OperationError) {
    super(error.code);
  }
}
/** Explicitly typed, so code after a call is known to be unreachable. */
const fail: (error: OperationError) => never = (error) => {
  throw new OperationFailure(error);
};

type OperationOf<K extends Operation['kind']> = Extract<Operation, { kind: K }>;
type CellOperation = OperationOf<
  'setCellValue' | 'setCellSchema' | 'setCellSettings' | 'setCellStyle'
>;

// ---- positions ----------------------------------------------------------------------------

/** Row and column positions of a table. */
interface Grid {
  readonly rows: ReadonlyMap<RowId, number>;
  readonly columns: ReadonlyMap<ColumnId, number>;
}
const gridOf = (table: Table): Grid => ({
  rows: new Map(table.rows.map((row, index) => [row.id, index])),
  columns: new Map(table.columns.map((column, index) => [column.id, index])),
});

interface Bounds {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}
/** Positions of a range's corners, or undefined when one no longer exists. */
const boundsOf = (grid: Grid, range: MergedRange): Bounds | undefined => {
  const top = grid.rows.get(range.topRowId);
  const bottom = grid.rows.get(range.bottomRowId);
  const left = grid.columns.get(range.leftColumnId);
  const right = grid.columns.get(range.rightColumnId);
  if (top === undefined || bottom === undefined || left === undefined || right === undefined) {
    return undefined;
  }
  return { top, bottom, left, right };
};

/** The merge covering a position, and whether the position is its anchor (top-left). */
const mergeAt = (
  table: Table,
  grid: Grid,
  rowId: RowId,
  columnId: ColumnId,
): { readonly anchor: boolean } | undefined => {
  const row = grid.rows.get(rowId);
  const column = grid.columns.get(columnId);
  if (row === undefined || column === undefined) return undefined;
  for (const range of table.merges ?? []) {
    const bounds = boundsOf(grid, range);
    if (bounds === undefined) continue;
    if (row < bounds.top || row > bounds.bottom || column < bounds.left || column > bounds.right) {
      continue;
    }
    return { anchor: row === bounds.top && column === bounds.left };
  }
  return undefined;
};

/** Ordering key of a cell: by row, then column position. Unknown positions go last. */
const cellRank = (grid: Grid, cell: Cell): readonly [number, number] => [
  grid.rows.get(cell.rowId) ?? Number.POSITIVE_INFINITY,
  grid.columns.get(cell.columnId) ?? Number.POSITIVE_INFINITY,
];
const before = (a: readonly [number, number], b: readonly [number, number]): boolean =>
  a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

/**
 * Inserts cells keeping row-then-column order, so removing and re-adding cells gives back the
 * same list. Linear in the table size.
 */
const insertCells = (cells: readonly Cell[], added: readonly Cell[], grid: Grid): Cell[] => {
  const incoming = [...added].sort((a, b) => {
    const [ra, rb] = [cellRank(grid, a), cellRank(grid, b)];
    return before(ra, rb) ? -1 : before(rb, ra) ? 1 : 0;
  });
  const result: Cell[] = [];
  let next = 0;
  for (const cell of cells) {
    const rank = cellRank(grid, cell);
    for (let candidate = incoming[next]; candidate !== undefined; candidate = incoming[next]) {
      if (!before(cellRank(grid, candidate), rank)) break;
      result.push(candidate);
      next += 1;
    }
    result.push(cell);
  }
  return [...result, ...incoming.slice(next)];
};

/** Inserts a merge keeping top-then-left order. */
const insertMerge = (
  merges: readonly MergedRange[],
  range: MergedRange,
  grid: Grid,
): MergedRange[] => {
  const rank = (candidate: MergedRange): readonly [number, number] => {
    const bounds = boundsOf(grid, candidate);
    return bounds === undefined
      ? [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY]
      : [bounds.top, bounds.left];
  };
  const at = merges.findIndex((other) => before(rank(range), rank(other)));
  return at === -1 ? [...merges, range] : [...merges.slice(0, at), range, ...merges.slice(at)];
};

const insertAt = <T>(list: readonly T[], index: number, item: T): T[] => [
  ...list.slice(0, index),
  item,
  ...list.slice(index),
];
const removeAt = <T>(list: readonly T[], index: number): T[] => [
  ...list.slice(0, index),
  ...list.slice(index + 1),
];

/** A table without merges keeps no empty `merges` list. */
const withMerges = (table: Table, merges: readonly MergedRange[]): Table => {
  const next: Table = { ...table, merges: [...merges] };
  if (merges.length === 0) delete next.merges;
  return next;
};

// ---- lookups ------------------------------------------------------------------------------

const tableAt = (workbook: Workbook, tableId: string): { table: Table; index: number } => {
  const index = workbook.tables.findIndex((table) => table.id === tableId);
  const table = workbook.tables[index];
  return table === undefined
    ? fail({ code: 'NotFound', entity: 'table', id: tableId })
    : { table, index };
};

const replaceTable = (workbook: Workbook, index: number, table: Table): Workbook => ({
  ...workbook,
  tables: workbook.tables.map((current, at) => (at === index ? table : current)),
});

/** Applies `update` to one table. */
const updateTable = (
  workbook: Workbook,
  tableId: string,
  update: (table: Table) => Table,
): Workbook => {
  const { table, index } = tableAt(workbook, tableId);
  return replaceTable(workbook, index, update(table));
};

const cellIdsOf = (workbook: Workbook): Set<string> =>
  new Set(workbook.tables.flatMap((table) => table.cells.map((cell) => cell.id)));

const requireFrom = (field: string, current: unknown, from: unknown): void => {
  if (!sameData(current, from)) fail({ code: 'Conflict', field });
};

const isBlank = (cell: Cell): boolean =>
  cell.value.type === 'empty' &&
  cell.schema === undefined &&
  cell.settings === undefined &&
  cell.style === undefined;

/** Checks a cell against the merge rules of its table. */
const checkMergeRules = (table: Table, grid: Grid, cell: Cell): void => {
  const merge = mergeAt(table, grid, cell.rowId, cell.columnId);
  if (merge === undefined) return;
  if (cell.schema !== undefined) fail({ code: 'CellMerged', cellId: cell.id, reason: 'schema' });
  if (!merge.anchor && cell.value.type !== 'empty') {
    fail({ code: 'CellMerged', cellId: cell.id, reason: 'covered' });
  }
};

/**
 * Checks cells about to be added to `table` (which already has their row or column): each
 * belongs where `belongs` says, sits on an existing row and column, has a new ID and a free
 * position, and keeps the merge rules.
 */
const checkNewCells = (
  workbook: Workbook,
  table: Table,
  cells: readonly Cell[],
  belongs: (cell: Cell) => 'wrongRow' | 'wrongColumn' | undefined,
): void => {
  const grid = gridOf(table);
  const ids = cellIdsOf(workbook);
  const taken = new Map(
    table.cells.map((cell) => [`${cell.rowId}\u0000${cell.columnId}`, cell.id]),
  );
  for (const cell of cells) {
    const misplaced = belongs(cell);
    if (misplaced !== undefined) fail({ code: 'InvalidCell', cellId: cell.id, reason: misplaced });
    if (!grid.rows.has(cell.rowId))
      fail({ code: 'InvalidCell', cellId: cell.id, reason: 'unknownRow' });
    if (!grid.columns.has(cell.columnId)) {
      fail({ code: 'InvalidCell', cellId: cell.id, reason: 'unknownColumn' });
    }
    if (ids.has(cell.id)) fail({ code: 'AlreadyExists', entity: 'cell', id: cell.id });
    ids.add(cell.id);
    const position = `${cell.rowId}\u0000${cell.columnId}`;
    const occupant = taken.get(position);
    if (occupant !== undefined) {
      fail({ code: 'PositionTaken', rowId: cell.rowId, columnId: cell.columnId, cellId: occupant });
    }
    taken.set(position, cell.id);
    checkMergeRules(table, grid, cell);
  }
};

/** Checks a range that is about to be merged into a table with merges `others`. */
const checkRange = (
  table: Table,
  grid: Grid,
  range: MergedRange,
  others: readonly MergedRange[],
): void => {
  for (const id of [range.topRowId, range.bottomRowId]) {
    if (!grid.rows.has(id)) fail({ code: 'NotFound', entity: 'row', id });
  }
  for (const id of [range.leftColumnId, range.rightColumnId]) {
    if (!grid.columns.has(id)) fail({ code: 'NotFound', entity: 'column', id });
  }
  const bounds = boundsOf(grid, range);
  if (bounds === undefined) return;
  if (bounds.top > bounds.bottom || bounds.left > bounds.right) {
    fail({ code: 'MergeBlocked', reason: 'invertedRange' });
  }
  if (bounds.top === bounds.bottom && bounds.left === bounds.right) {
    fail({ code: 'MergeBlocked', reason: 'singleCell' });
  }
  for (const other of others) {
    const o = boundsOf(grid, other);
    if (o === undefined) continue;
    const apart =
      bounds.bottom < o.top ||
      o.bottom < bounds.top ||
      bounds.right < o.left ||
      o.right < bounds.left;
    if (!apart) fail({ code: 'MergeBlocked', reason: 'overlap' });
  }
  for (const cell of table.cells) {
    const row = grid.rows.get(cell.rowId);
    const column = grid.columns.get(cell.columnId);
    if (row === undefined || column === undefined) continue;
    if (row < bounds.top || row > bounds.bottom || column < bounds.left || column > bounds.right) {
      continue;
    }
    if (cell.schema !== undefined)
      fail({ code: 'MergeBlocked', reason: 'schema', cellId: cell.id });
    const anchor = row === bounds.top && column === bounds.left;
    if (!anchor && cell.value.type !== 'empty') {
      fail({ code: 'MergeBlocked', reason: 'hiddenValue', cellId: cell.id });
    }
  }
};

/** Cells listed by an operation must be exactly the table's cells it names (any order). */
const requireSameCells = (actual: readonly Cell[], recorded: readonly Cell[]): void => {
  const byId = new Map(actual.map((cell) => [cell.id, cell]));
  const same =
    actual.length === recorded.length &&
    recorded.every((cell) => sameData(byId.get(cell.id), cell));
  if (!same) fail({ code: 'Conflict', field: 'cells' });
};

// ---- custom blocks --------------------------------------------------------------------------

/** Every customBlock node of a schema must use a block version the workbook has. */
const requireKnownBlocks = (workbook: Workbook, schema: CellSchema): void => {
  const blocks = workbook.customBlocks ?? [];
  for (const use of blockUsesOf(schema)) {
    if (findBlockVersion(blocks, use.blockId, use.version) === undefined) {
      fail({ code: 'UnknownBlock', blockId: use.blockId, version: use.version });
    }
  }
};

/** A workbook without custom blocks keeps no empty `customBlocks` list. */
const withBlocks = (workbook: Workbook, blocks: readonly CustomBlock[]): Workbook => {
  const next: Workbook = { ...workbook, customBlocks: [...blocks] };
  if (blocks.length === 0) delete next.customBlocks;
  return next;
};

const setCustomBlock = (workbook: Workbook, operation: OperationOf<'setCustomBlock'>): Workbook => {
  const { blockId, from, to } = operation;
  const blocks = workbook.customBlocks ?? [];
  const index = blocks.findIndex((block) => block.id === blockId);
  const current = blocks[index] ?? null;
  requireFrom('from', current, from);
  if (to === null) {
    if (current === null) return workbook;
    const usedBy = blockUserOf(workbook, blockId);
    if (usedBy !== undefined) fail({ code: 'BlockInUse', blockId, usedBy });
    return withBlocks(workbook, removeAt(blocks, index));
  }
  if (to.id !== blockId) fail({ code: 'Conflict', field: 'to' });
  if (current === null && blocks.length >= maxCustomBlocksPerWorkbook) {
    fail({
      code: 'LimitExceeded',
      limit: 'maxCustomBlocksPerWorkbook',
      max: maxCustomBlocksPerWorkbook,
    });
  }
  const problem = customBlockProblem(blocks, current, to);
  if (problem !== undefined) fail({ code: 'InvalidBlock', blockId, problem });
  // Dropping saved versions (undoing added ones) needs them unused.
  if (current !== null && to.versions.length < current.versions.length) {
    const usedBy = blockUserOf(workbook, blockId, to.versions.length + 1);
    if (usedBy !== undefined) fail({ code: 'BlockInUse', blockId, usedBy });
  }
  return withBlocks(
    workbook,
    current === null ? [...blocks, to] : blocks.map((block, at) => (at === index ? to : block)),
  );
};

// ---- cells ----------------------------------------------------------------------------------

const currentField = (operation: CellOperation, cell: Cell | undefined): unknown => {
  switch (operation.kind) {
    case 'setCellValue':
      return cell?.value ?? EMPTY;
    case 'setCellSchema':
      return cell?.schema ?? null;
    case 'setCellSettings':
      return cell?.settings ?? null;
    case 'setCellStyle':
      return cell?.style ?? null;
  }
};

const writeField = (operation: CellOperation, cell: Cell): Cell => {
  const next: Cell = { ...cell };
  switch (operation.kind) {
    case 'setCellValue':
      next.value = operation.to;
      break;
    case 'setCellSchema':
      if (operation.to === null) delete next.schema;
      else next.schema = operation.to;
      break;
    case 'setCellSettings':
      if (operation.to === null) delete next.settings;
      else next.settings = operation.to;
      break;
    case 'setCellStyle':
      if (operation.to === null) delete next.style;
      else next.style = operation.to;
      break;
  }
  return next;
};

const applyCellOperation = (workbook: Workbook, operation: CellOperation): Workbook => {
  const { tableId, cellId, rowId, columnId } = operation.cell;
  return updateTable(workbook, tableId, (table) => {
    const grid = gridOf(table);
    if (!grid.rows.has(rowId)) fail({ code: 'NotFound', entity: 'row', id: rowId });
    if (!grid.columns.has(columnId)) fail({ code: 'NotFound', entity: 'column', id: columnId });

    const index = table.cells.findIndex((cell) => cell.id === cellId);
    const existing = table.cells[index];
    let base: Cell;
    if (operation.presence === 'create') {
      if (cellIdsOf(workbook).has(cellId))
        fail({ code: 'AlreadyExists', entity: 'cell', id: cellId });
      const occupant = table.cells.find(
        (cell) => cell.rowId === rowId && cell.columnId === columnId,
      );
      if (occupant !== undefined)
        fail({ code: 'PositionTaken', rowId, columnId, cellId: occupant.id });
      base = { id: cellId, rowId, columnId, value: EMPTY };
    } else {
      if (existing === undefined) return fail({ code: 'NotFound', entity: 'cell', id: cellId });
      if (existing.rowId !== rowId || existing.columnId !== columnId) {
        fail({ code: 'Conflict', field: 'cell' });
      }
      base = existing;
    }
    requireFrom('from', currentField(operation, existing), operation.from);
    if (operation.kind === 'setCellSchema' && operation.to !== null) {
      requireKnownBlocks(workbook, operation.to);
    }

    const updated = writeField(operation, base);
    checkMergeRules(table, grid, updated);
    if (operation.presence === 'remove') {
      if (!isBlank(updated)) fail({ code: 'CellNotBlank', cellId });
      return { ...table, cells: removeAt(table.cells, index) };
    }
    if (operation.presence === 'create') {
      return { ...table, cells: insertCells(table.cells, [updated], grid) };
    }
    return { ...table, cells: table.cells.map((cell, at) => (at === index ? updated : cell)) };
  });
};

// ---- tables -------------------------------------------------------------------------------

const addTable = (workbook: Workbook, operation: OperationOf<'addTable'>): Workbook => {
  const { table, index } = operation;
  if (index > workbook.tables.length) {
    fail({ code: 'InvalidIndex', index, max: workbook.tables.length });
  }
  if (workbook.tables.some((other) => other.id === table.id)) {
    fail({ code: 'AlreadyExists', entity: 'table', id: table.id });
  }
  const rowIds = new Set<string>();
  for (const row of table.rows) {
    if (rowIds.has(row.id)) fail({ code: 'AlreadyExists', entity: 'row', id: row.id });
    rowIds.add(row.id);
  }
  const columnIds = new Set<string>();
  for (const column of table.columns) {
    if (columnIds.has(column.id)) fail({ code: 'AlreadyExists', entity: 'column', id: column.id });
    columnIds.add(column.id);
  }
  // Merges first: each against the ones before it, cells against all of them.
  const grid = gridOf(table);
  const merges = table.merges ?? [];
  merges.forEach((range, at) => {
    checkRange({ ...table, cells: [] }, grid, range, merges.slice(0, at));
  });
  checkNewCells(workbook, { ...table, cells: [] }, table.cells, () => undefined);
  return { ...workbook, tables: insertAt(workbook.tables, index, table) };
};

const removeTable = (workbook: Workbook, operation: OperationOf<'removeTable'>): Workbook => {
  const { table, index } = operation;
  const actual = workbook.tables[index];
  if (actual?.id !== table.id) {
    return workbook.tables.some((other) => other.id === table.id)
      ? fail({ code: 'Conflict', field: 'index' })
      : fail({ code: 'NotFound', entity: 'table', id: table.id });
  }
  requireFrom('table', actual, table);
  return { ...workbook, tables: removeAt(workbook.tables, index) };
};

// ---- columns and rows ---------------------------------------------------------------------

const columnAt = (table: Table, columnId: string): number => {
  const index = table.columns.findIndex((column) => column.id === columnId);
  return index === -1 ? fail({ code: 'NotFound', entity: 'column', id: columnId }) : index;
};

const changeColumn = (
  workbook: Workbook,
  tableId: string,
  columnId: string,
  field: 'name' | 'type' | 'width' | 'format',
  from: unknown,
  write: (column: Table['columns'][number]) => Table['columns'][number],
): Workbook =>
  updateTable(workbook, tableId, (table) => {
    const index = columnAt(table, columnId);
    const column = table.columns[index];
    if (column === undefined) return table;
    requireFrom('from', column[field] ?? null, from);
    return { ...table, columns: table.columns.map((c, at) => (at === index ? write(c) : c)) };
  });

const addColumn = (workbook: Workbook, operation: OperationOf<'addColumn'>): Workbook =>
  updateTable(workbook, operation.tableId, (table) => {
    const { column, index, cells } = operation;
    if (index > table.columns.length)
      fail({ code: 'InvalidIndex', index, max: table.columns.length });
    if (table.columns.some((other) => other.id === column.id)) {
      fail({ code: 'AlreadyExists', entity: 'column', id: column.id });
    }
    const widened: Table = { ...table, columns: insertAt(table.columns, index, column) };
    checkNewCells(workbook, widened, cells, (cell) =>
      cell.columnId === column.id ? undefined : 'wrongColumn',
    );
    return { ...widened, cells: insertCells(table.cells, cells, gridOf(widened)) };
  });

const removeColumn = (workbook: Workbook, operation: OperationOf<'removeColumn'>): Workbook =>
  updateTable(workbook, operation.tableId, (table) => {
    const { column, index, cells } = operation;
    const actual = table.columns[index];
    if (actual?.id !== column.id) {
      columnAt(table, column.id);
      fail({ code: 'Conflict', field: 'index' });
    }
    requireFrom('column', actual, column);
    const edge = (table.merges ?? []).some(
      (range) => range.leftColumnId === column.id || range.rightColumnId === column.id,
    );
    if (edge) fail({ code: 'MergeEdge', entity: 'column', id: column.id });
    requireSameCells(
      table.cells.filter((cell) => cell.columnId === column.id),
      cells,
    );
    return {
      ...table,
      columns: removeAt(table.columns, index),
      cells: table.cells.filter((cell) => cell.columnId !== column.id),
    };
  });

/** Sets (or, for null, deletes) one optional field of a row, after checking `from`. */
const changeRow = (
  workbook: Workbook,
  operation: OperationOf<'renameRow' | 'setRowHeight'>,
  field: 'name' | 'height',
): Workbook =>
  updateTable(workbook, operation.tableId, (table) => {
    const index = table.rows.findIndex((row) => row.id === operation.rowId);
    const row = table.rows[index];
    if (row === undefined) return fail({ code: 'NotFound', entity: 'row', id: operation.rowId });
    requireFrom('from', row[field] ?? null, operation.from);
    const next: Table['rows'][number] = { ...row };
    if (operation.to === null) delete next[field];
    else if (operation.kind === 'renameRow') next.name = operation.to;
    else next.height = operation.to;
    return { ...table, rows: table.rows.map((r, at) => (at === index ? next : r)) };
  });

const addRow = (workbook: Workbook, operation: OperationOf<'addRow'>): Workbook =>
  updateTable(workbook, operation.tableId, (table) => {
    const { row, index, cells } = operation;
    if (index > table.rows.length) fail({ code: 'InvalidIndex', index, max: table.rows.length });
    if (table.rows.some((other) => other.id === row.id)) {
      fail({ code: 'AlreadyExists', entity: 'row', id: row.id });
    }
    if (table.rows.length >= maxRowsPerTable) {
      fail({ code: 'LimitExceeded', limit: 'maxRowsPerTable', max: maxRowsPerTable });
    }
    const longer: Table = { ...table, rows: insertAt(table.rows, index, row) };
    checkNewCells(workbook, longer, cells, (cell) =>
      cell.rowId === row.id ? undefined : 'wrongRow',
    );
    return { ...longer, cells: insertCells(table.cells, cells, gridOf(longer)) };
  });

const removeRow = (workbook: Workbook, operation: OperationOf<'removeRow'>): Workbook =>
  updateTable(workbook, operation.tableId, (table) => {
    const { row, index, cells } = operation;
    const actual = table.rows[index];
    if (actual?.id !== row.id) {
      if (!table.rows.some((other) => other.id === row.id)) {
        fail({ code: 'NotFound', entity: 'row', id: row.id });
      }
      fail({ code: 'Conflict', field: 'index' });
    }
    requireFrom('row', actual, row);
    const edge = (table.merges ?? []).some(
      (range) => range.topRowId === row.id || range.bottomRowId === row.id,
    );
    if (edge) fail({ code: 'MergeEdge', entity: 'row', id: row.id });
    requireSameCells(
      table.cells.filter((cell) => cell.rowId === row.id),
      cells,
    );
    return {
      ...table,
      rows: removeAt(table.rows, index),
      cells: table.cells.filter((cell) => cell.rowId !== row.id),
    };
  });

// ---- merges ---------------------------------------------------------------------------------

const mergeCells = (workbook: Workbook, operation: OperationOf<'mergeCells'>): Workbook =>
  updateTable(workbook, operation.tableId, (table) => {
    const grid = gridOf(table);
    const merges = table.merges ?? [];
    checkRange(table, grid, operation.range, merges);
    return withMerges(table, insertMerge(merges, operation.range, grid));
  });

const unmergeCells = (workbook: Workbook, operation: OperationOf<'unmergeCells'>): Workbook =>
  updateTable(workbook, operation.tableId, (table) => {
    const merges = table.merges ?? [];
    const index = merges.findIndex((range) => sameData(range, operation.range));
    if (index === -1) fail({ code: 'NotFound', entity: 'merge', range: operation.range });
    return withMerges(table, removeAt(merges, index));
  });

// ---- dispatch -----------------------------------------------------------------------------

const apply = (workbook: Workbook, operation: Operation): Workbook => {
  switch (operation.kind) {
    case 'setCellValue':
    case 'setCellSchema':
    case 'setCellSettings':
    case 'setCellStyle':
      return applyCellOperation(workbook, operation);
    case 'addTable':
      return addTable(workbook, operation);
    case 'removeTable':
      return removeTable(workbook, operation);
    case 'renameTable':
      return updateTable(workbook, operation.tableId, (table) => {
        requireFrom('from', table.name, operation.from);
        return { ...table, name: operation.to };
      });
    case 'moveTable':
      return updateTable(workbook, operation.tableId, (table) => {
        requireFrom('from', table.position, operation.from);
        return { ...table, position: operation.to };
      });
    case 'resizeTable':
      return updateTable(workbook, operation.tableId, (table) => {
        requireFrom('from', table.size, operation.from);
        return { ...table, size: operation.to };
      });
    case 'addColumn':
      return addColumn(workbook, operation);
    case 'removeColumn':
      return removeColumn(workbook, operation);
    case 'renameColumn':
      return changeColumn(
        workbook,
        operation.tableId,
        operation.columnId,
        'name',
        operation.from,
        (c) => ({
          ...c,
          name: operation.to,
        }),
      );
    case 'changeColumnType':
      return changeColumn(
        workbook,
        operation.tableId,
        operation.columnId,
        'type',
        operation.from,
        (c) => ({
          ...c,
          type: operation.to,
        }),
      );
    case 'setColumnWidth':
      return changeColumn(
        workbook,
        operation.tableId,
        operation.columnId,
        'width',
        operation.from,
        (c) => ({
          ...c,
          width: operation.to,
        }),
      );
    case 'setColumnFormat':
      return changeColumn(
        workbook,
        operation.tableId,
        operation.columnId,
        'format',
        operation.from,
        (c) => {
          const next = { ...c };
          if (operation.to === null) delete next.format;
          else next.format = operation.to;
          return next;
        },
      );
    case 'addRow':
      return addRow(workbook, operation);
    case 'removeRow':
      return removeRow(workbook, operation);
    case 'renameRow':
      return changeRow(workbook, operation, 'name');
    case 'setRowHeight':
      return changeRow(workbook, operation, 'height');
    case 'mergeCells':
      return mergeCells(workbook, operation);
    case 'unmergeCells':
      return unmergeCells(workbook, operation);
    case 'setCustomBlock':
      return setCustomBlock(workbook, operation);
  }
};

/** Validates an operation against the contract; the parsed copy shares nothing with the input. */
export const parseOperation = (
  operation: unknown,
): { ok: true; operation: Operation } | { ok: false; error: OperationError } => {
  const parsed = Operation.safeParse(operation);
  if (parsed.success) return { ok: true, operation: parsed.data };
  const path = (parsed.error.issues[0]?.path ?? []).map((part) =>
    typeof part === 'number' ? part : String(part),
  );
  return { ok: false, error: { code: 'InvalidOperation', path } };
};

/** Runs `step`, turning an OperationFailure into an error result. */
export const attempt = <T>(
  step: () => T,
): { ok: true; value: T } | { ok: false; error: OperationError } => {
  try {
    return { ok: true, value: step() };
  } catch (error: unknown) {
    if (error instanceof OperationFailure) return { ok: false, error: error.error };
    throw error;
  }
};

/**
 * Applies an operation to a workbook and returns the new workbook, or a typed error (and no
 * change) when the operation is invalid, was made for another state of the workbook, or would
 * break a rule. Never mutates its arguments. The revision is left to whoever saves the result.
 */
export const applyOperation = (workbook: Workbook, operation: Operation): ApplyResult => {
  const parsed = parseOperation(operation);
  if (!parsed.ok) return parsed;
  const result = attempt(() => apply(workbook, parsed.operation));
  return result.ok ? { ok: true, workbook: result.value } : result;
};
