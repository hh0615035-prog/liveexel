import {
  CustomBlock,
  Operation,
  OperationId,
  UtcDateTime,
  Workbook,
  maxCustomBlocksPerWorkbook,
  maxRowsPerTable,
  type CellValue,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { applyOperation } from './apply.js';
import { invertOperation } from './invert.js';
import type { ApplyResult, OperationIdentity } from './types.js';

// ---- fixtures ----------------------------------------------------------------------------

const AT = '2026-12-22T10:00:00Z';
const num = (value: string): CellValue => ({ type: 'number', value });
const text = (value: string): CellValue => ({ type: 'text', value });
const empty: CellValue = { type: 'empty' };
const constantSchema = (value: CellValue) => ({
  schemaVersion: 1,
  nodes: [
    { id: 'k', kind: 'constant', kindVersion: 1, inputs: [], outputs: [], config: { value } },
  ],
  edges: [],
});
const settings = {
  paused: false,
  triggerOnDependencyChange: true,
  webhookTrigger: false,
  historyEnabled: true,
};

/** Freezes a value and everything inside it, so any mutation throws. */
const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
};

const pricesTable = {
  id: 't1',
  name: 'Prices',
  position: { x: 0, y: 0 },
  size: { width: 400, height: 200 },
  columns: [
    { id: 'colA', name: 'Item', type: 'text', width: 120 },
    { id: 'colB', name: 'Price', type: 'number', width: 80, format: '0.00' },
    { id: 'colC', name: 'Qty', type: 'number', width: 60 },
    { id: 'colD', name: 'Note', type: 'text', width: 100 },
  ],
  rows: [{ id: 'r1' }, { id: 'r2', height: 30 }, { id: 'r3' }, { id: 'r4' }],
  // Row-then-column order.
  cells: [
    { id: 'a1', rowId: 'r1', columnId: 'colA', value: text('Tea') },
    { id: 'b1', rowId: 'r1', columnId: 'colB', value: num('2') },
    {
      id: 'c2',
      rowId: 'r2',
      columnId: 'colC',
      value: num('5'),
      schema: constantSchema(num('5')),
      style: { bold: true },
    },
    { id: 'b3', rowId: 'r3', columnId: 'colB', value: num('7') },
  ],
  merges: [{ topRowId: 'r3', leftColumnId: 'colD', bottomRowId: 'r4', rightColumnId: 'colD' }],
};
const totalsTable = {
  id: 't2',
  name: 'Totals',
  position: { x: 500, y: 0 },
  size: { width: 200, height: 100 },
  columns: [{ id: 'tot', name: 'Total', type: 'number', width: 80 }],
  rows: [{ id: 's1' }],
  cells: [{ id: 'x1', rowId: 's1', columnId: 'tot', value: empty }],
};
const workbook = deepFreeze(
  Workbook.parse({
    id: 'wb1',
    workspaceId: 'ws1',
    name: 'Budget',
    schemaVersion: 1,
    revision: 7,
    tables: [pricesTable, totalsTable],
  }),
);

/** A custom block `id`: version n multiplies its input by factors[n - 1]. */
const scaleBlock = (id: string, ...factors: string[]): CustomBlock =>
  CustomBlock.parse({
    id,
    name: 'Scale',
    versions: factors.map((factor, index) => ({
      version: index + 1,
      inputs: [{ key: 'x', type: 'number', targets: [{ nodeId: 'times', port: 'left' }] }],
      outputs: [{ key: 'value', type: 'number', source: { nodeId: 'times', port: 'value' } }],
      body: {
        schemaVersion: 1,
        nodes: [
          {
            id: 'factor',
            kind: 'constant',
            kindVersion: 1,
            inputs: [],
            outputs: [],
            config: { value: num(factor) },
          },
          {
            id: 'times',
            kind: 'math',
            kindVersion: 1,
            inputs: [],
            outputs: [],
            config: { op: 'multiply' },
          },
        ],
        edges: [
          { from: { nodeId: 'factor', port: 'value' }, to: { nodeId: 'times', port: 'right' } },
        ],
      },
    })),
  });
/** A schema with one node using block `blockId` at `version`. */
const usingSchema = (blockId: string, version: number) => ({
  schemaVersion: 1,
  nodes: [
    {
      id: 'uses',
      kind: 'customBlock',
      kindVersion: 1,
      inputs: [{ key: 'x', type: 'any' }],
      outputs: [{ key: 'value', type: 'any' }],
      config: { blockId, version },
    },
  ],
  edges: [],
});

const op = (kind: string, fields: Record<string, unknown>): Operation =>
  Operation.parse({ id: 'op1', at: AT, kind, ...fields });
const at = (cellId: string, rowId: string, columnId: string, tableId = 't1') => ({
  tableId,
  cellId,
  rowId,
  columnId,
});
const identity: OperationIdentity = { id: OperationId.parse('undo1'), at: UtcDateTime.parse(AT) };

const applied = (result: ApplyResult): Workbook => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result.workbook;
};
const tableOf = (book: Workbook, id = 't1') => book.tables.find((table) => table.id === id);

// One valid operation of every kind (and every cell presence) on the fixture.
const operations: readonly [string, Operation][] = [
  [
    'set a value',
    op('setCellValue', {
      cell: at('b1', 'r1', 'colB'),
      presence: 'existing',
      from: num('2'),
      to: num('3'),
    }),
  ],
  [
    'create a cell with a value',
    op('setCellValue', {
      cell: at('n1', 'r2', 'colA'),
      presence: 'create',
      from: empty,
      to: text('Coffee'),
    }),
  ],
  [
    'clear and remove a cell',
    op('setCellValue', {
      cell: at('a1', 'r1', 'colA'),
      presence: 'remove',
      from: text('Tea'),
      to: empty,
    }),
  ],
  [
    'set a schema',
    op('setCellSchema', {
      cell: at('b1', 'r1', 'colB'),
      presence: 'existing',
      from: null,
      to: constantSchema(num('1')),
    }),
  ],
  [
    'create a cell with a schema',
    op('setCellSchema', {
      cell: at('n2', 'r3', 'colC'),
      presence: 'create',
      from: null,
      to: constantSchema(num('1')),
    }),
  ],
  [
    'set settings',
    op('setCellSettings', {
      cell: at('c2', 'r2', 'colC'),
      presence: 'existing',
      from: null,
      to: settings,
    }),
  ],
  [
    'clear a style',
    op('setCellStyle', {
      cell: at('c2', 'r2', 'colC'),
      presence: 'existing',
      from: { bold: true },
      to: null,
    }),
  ],
  [
    'create a styled cell',
    op('setCellStyle', {
      cell: at('n3', 'r4', 'colA'),
      presence: 'create',
      from: null,
      to: { italic: true },
    }),
  ],
  [
    'add a table',
    op('addTable', {
      index: 1,
      table: {
        id: 't3',
        name: 'Notes',
        position: { x: 0, y: 300 },
        size: { width: 100, height: 100 },
        columns: [{ id: 'n', name: 'Note', type: 'text', width: 90 }],
        rows: [{ id: 'q1' }, { id: 'q2' }],
        cells: [{ id: 'q1n', rowId: 'q1', columnId: 'n', value: text('hi') }],
        merges: [{ topRowId: 'q1', leftColumnId: 'n', bottomRowId: 'q2', rightColumnId: 'n' }],
      },
    }),
  ],
  ['remove a table', op('removeTable', { index: 1, table: totalsTable })],
  ['rename a table', op('renameTable', { tableId: 't1', from: 'Prices', to: 'Costs' })],
  ['move a table', op('moveTable', { tableId: 't1', from: { x: 0, y: 0 }, to: { x: -50, y: 20 } })],
  [
    'resize a table',
    op('resizeTable', {
      tableId: 't2',
      from: { width: 200, height: 100 },
      to: { width: 250, height: 90 },
    }),
  ],
  [
    'add a column with a cell',
    op('addColumn', {
      tableId: 't1',
      index: 1,
      column: { id: 'colX', name: 'Code', type: 'text', width: 50 },
      cells: [{ id: 'x2', rowId: 'r2', columnId: 'colX', value: text('T-1') }],
    }),
  ],
  [
    'remove a column with its cells',
    op('removeColumn', {
      tableId: 't1',
      index: 2,
      column: pricesTable.columns[2],
      cells: [pricesTable.cells[2]],
    }),
  ],
  [
    'rename a column',
    op('renameColumn', { tableId: 't1', columnId: 'colA', from: 'Item', to: 'Name' }),
  ],
  [
    'change a column type',
    op('changeColumnType', { tableId: 't1', columnId: 'colC', from: 'number', to: 'currency' }),
  ],
  [
    'set a column width',
    op('setColumnWidth', { tableId: 't1', columnId: 'colA', from: 120, to: 150 }),
  ],
  [
    'clear a column format',
    op('setColumnFormat', { tableId: 't1', columnId: 'colB', from: '0.00', to: null }),
  ],
  [
    'set a column format',
    op('setColumnFormat', { tableId: 't1', columnId: 'colA', from: null, to: '@' }),
  ],
  [
    'add a row with a cell',
    op('addRow', {
      tableId: 't1',
      index: 1,
      row: { id: 'rX', height: 40 },
      cells: [{ id: 'xb', rowId: 'rX', columnId: 'colB', value: num('9') }],
    }),
  ],
  [
    'remove a row with its cells',
    op('removeRow', {
      tableId: 't1',
      index: 1,
      row: { id: 'r2', height: 30 },
      cells: [pricesTable.cells[2]],
    }),
  ],
  ['name a row', op('renameRow', { tableId: 't1', rowId: 'r1', from: null, to: 'Opening' })],
  ['set a row height', op('setRowHeight', { tableId: 't1', rowId: 'r1', from: null, to: 44 })],
  ['reset a row height', op('setRowHeight', { tableId: 't1', rowId: 'r2', from: 30, to: null })],
  [
    'merge cells (anchor keeps its value)',
    op('mergeCells', {
      tableId: 't1',
      range: { topRowId: 'r1', leftColumnId: 'colA', bottomRowId: 'r2', rightColumnId: 'colA' },
    }),
  ],
  ['unmerge cells', op('unmergeCells', { tableId: 't1', range: pricesTable.merges[0] })],
  [
    'create a custom block',
    op('setCustomBlock', { blockId: 'scale', from: null, to: scaleBlock('scale', '2') }),
  ],
];

// ---- tests --------------------------------------------------------------------------------

describe('applyOperation and invertOperation', () => {
  it('cover every operation kind', () => {
    const kinds = new Set(operations.map(([, operation]) => operation.kind));
    expect([...kinds].sort()).toEqual(
      Operation.options.map((option) => option.shape.kind.value).sort(),
    );
  });

  it.each(operations)(
    '%s: applies, and its inverse restores the workbook exactly',
    (_name, operation) => {
      const changed = applied(applyOperation(workbook, operation));
      expect(changed).not.toStrictEqual(workbook);
      const inverse = invertOperation(workbook, operation, identity);
      if (!inverse.ok) throw new Error(JSON.stringify(inverse.error));
      expect(inverse.operation).toMatchObject({ id: 'undo1', at: AT });
      expect(applied(applyOperation(changed, inverse.operation))).toStrictEqual(workbook);
      // Inverting the inverse gives the operation back.
      const again = invertOperation(changed, inverse.operation, {
        id: operation.id,
        at: operation.at,
      });
      expect(again).toStrictEqual({ ok: true, operation });
    },
  );

  it('never mutates its arguments (they are deeply frozen) and shares what it does not change', () => {
    const operation = deepFreeze(operations[0]?.[1]);
    if (operation === undefined) throw new Error('no operation');
    const changed = applied(applyOperation(workbook, operation));
    expect(changed.tables[1]).toBe(workbook.tables[1]);
    expect(tableOf(changed)?.rows).toBe(tableOf(workbook)?.rows);
    expect(changed.revision).toBe(workbook.revision);
  });

  it('keeps cells in row-then-column order when it creates them', () => {
    const [, create] = operations[1] ?? [];
    if (create === undefined) throw new Error('no operation');
    const cells = tableOf(applied(applyOperation(workbook, create)))?.cells.map((cell) => cell.id);
    expect(cells).toEqual(['a1', 'b1', 'n1', 'c2', 'b3']);
  });

  it('names rows and sets their heights, dropping a field set to null', () => {
    const named = applied(
      applyOperation(
        workbook,
        op('renameRow', { tableId: 't1', rowId: 'r2', from: null, to: 'Opening' }),
      ),
    );
    expect(tableOf(named)?.rows[1]).toStrictEqual({ id: 'r2', height: 30, name: 'Opening' });
    const taller = applied(
      applyOperation(named, op('setRowHeight', { tableId: 't1', rowId: 'r2', from: 30, to: 48 })),
    );
    expect(tableOf(taller)?.rows[1]).toStrictEqual({ id: 'r2', height: 48, name: 'Opening' });
    const reset = applied(
      applyOperation(
        taller,
        op('setRowHeight', { tableId: 't1', rowId: 'r2', from: 48, to: null }),
      ),
    );
    expect(tableOf(reset)?.rows[1]).toStrictEqual({ id: 'r2', name: 'Opening' });
    const unnamed = applied(
      applyOperation(
        reset,
        op('renameRow', { tableId: 't1', rowId: 'r2', from: 'Opening', to: null }),
      ),
    );
    expect(tableOf(unnamed)?.rows[1]).toStrictEqual({ id: 'r2' });
    expect(tableOf(unnamed)?.rows[0]).toBe(tableOf(workbook)?.rows[0]);
  });

  it('drops the merges field when the last merge goes', () => {
    const changed = applied(
      applyOperation(workbook, op('unmergeCells', { tableId: 't1', range: pricesTable.merges[0] })),
    );
    expect(tableOf(changed)).not.toHaveProperty('merges');
  });

  it('removes a row inside a merged range, which shrinks it; the inverse grows it back', () => {
    const range = {
      topRowId: 'r2',
      leftColumnId: 'colA',
      bottomRowId: 'r4',
      rightColumnId: 'colA',
    };
    const merged = applied(
      applyOperation(
        applied(
          applyOperation(
            workbook,
            op('unmergeCells', { tableId: 't1', range: pricesTable.merges[0] }),
          ),
        ),
        op('mergeCells', { tableId: 't1', range }),
      ),
    );
    const remove = op('removeRow', {
      tableId: 't1',
      index: 2,
      row: { id: 'r3' },
      cells: [pricesTable.cells[3]],
    });
    const changed = applied(applyOperation(merged, remove));
    expect(tableOf(changed)?.merges).toEqual([range]);
    const inverse = invertOperation(merged, remove, identity);
    if (!inverse.ok) throw new Error(JSON.stringify(inverse.error));
    expect(applied(applyOperation(changed, inverse.operation))).toStrictEqual(merged);
  });

  it('undoes a sequence of operations in reverse order', () => {
    const steps = operations.slice(0, 8).map(([, operation]) => operation);
    let current = workbook;
    const undo: Operation[] = [];
    for (const operation of steps) {
      const inverse = invertOperation(current, operation, identity);
      if (!inverse.ok) throw new Error(JSON.stringify(inverse.error));
      undo.unshift(inverse.operation);
      current = applied(applyOperation(current, operation));
    }
    for (const operation of undo) current = applied(applyOperation(current, operation));
    expect(current).toStrictEqual(workbook);
  });

  it('needs a valid ID and timestamp for the inverse', () => {
    const [, operation] = operations[0] ?? [];
    if (operation === undefined) throw new Error('no operation');
    const bad = { id: 'not valid', at: 'yesterday' } as unknown as OperationIdentity;
    expect(invertOperation(workbook, operation, bad)).toEqual({
      ok: false,
      error: { code: 'InvalidOperation', path: ['identity', 'id'] },
    });
    expect(
      // UtcDateTime is a plain string type: only the runtime check catches this.
      invertOperation(workbook, operation, { ...identity, at: 'yesterday' }),
    ).toMatchObject({
      ok: false,
      error: { path: ['identity', 'at'] },
    });
  });
});

describe('rules: typed errors instead of applying', () => {
  const cellOp = (
    kind: string,
    cell: ReturnType<typeof at>,
    presence: string,
    from: unknown,
    to: unknown,
  ) => op(kind, { cell, presence, from, to });
  const many = {
    ...totalsTable,
    rows: Array.from({ length: maxRowsPerTable }, (_, index) => ({ id: `s${String(index + 1)}` })),
  };
  const full = Workbook.parse({ ...workbook, tables: [pricesTable, many] });

  it.each([
    [
      'an unknown table',
      workbook,
      op('renameTable', { tableId: 'nope', from: 'a', to: 'b' }),
      { code: 'NotFound', entity: 'table', id: 'nope' },
    ],
    [
      'an unknown row',
      workbook,
      cellOp('setCellValue', at('a1', 'r9', 'colA'), 'existing', empty, empty),
      { code: 'NotFound', entity: 'row', id: 'r9' },
    ],
    [
      'an unknown column',
      workbook,
      op('renameColumn', { tableId: 't1', columnId: 'colZ', from: 'a', to: 'b' }),
      { code: 'NotFound', entity: 'column', id: 'colZ' },
    ],
    [
      'an unknown cell',
      workbook,
      cellOp('setCellValue', at('zz', 'r1', 'colA'), 'existing', empty, empty),
      { code: 'NotFound', entity: 'cell', id: 'zz' },
    ],
    [
      'a stale value',
      workbook,
      cellOp('setCellValue', at('b1', 'r1', 'colB'), 'existing', num('2.0'), num('3')),
      { code: 'Conflict', field: 'from' },
    ],
    [
      'a stale name',
      workbook,
      op('renameTable', { tableId: 't1', from: 'Old', to: 'New' }),
      { code: 'Conflict', field: 'from' },
    ],
    [
      'renaming an unknown row',
      workbook,
      op('renameRow', { tableId: 't1', rowId: 'r9', from: null, to: 'Total' }),
      { code: 'NotFound', entity: 'row', id: 'r9' },
    ],
    [
      'a stale row name',
      workbook,
      op('renameRow', { tableId: 't1', rowId: 'r1', from: 'Old', to: 'New' }),
      { code: 'Conflict', field: 'from' },
    ],
    [
      'a stale row height',
      workbook,
      op('setRowHeight', { tableId: 't1', rowId: 'r1', from: 30, to: 40 }),
      { code: 'Conflict', field: 'from' },
    ],
    [
      'a cell at another position',
      workbook,
      cellOp('setCellValue', at('b1', 'r2', 'colB'), 'existing', num('2'), num('3')),
      { code: 'Conflict', field: 'cell' },
    ],
    [
      'creating a cell whose ID exists',
      workbook,
      cellOp('setCellValue', at('x1', 'r2', 'colA'), 'create', empty, num('1')),
      { code: 'AlreadyExists', entity: 'cell', id: 'x1' },
    ],
    [
      'creating a cell on a taken position',
      workbook,
      cellOp('setCellValue', at('n1', 'r1', 'colA'), 'create', empty, num('1')),
      { code: 'PositionTaken', rowId: 'r1', columnId: 'colA', cellId: 'a1' },
    ],
    [
      'removing a cell that keeps its schema',
      workbook,
      cellOp('setCellValue', at('c2', 'r2', 'colC'), 'remove', num('5'), empty),
      { code: 'CellNotBlank', cellId: 'c2' },
    ],
    [
      'a schema in a merged range',
      workbook,
      cellOp('setCellSchema', at('n1', 'r4', 'colD'), 'create', null, constantSchema(num('1'))),
      { code: 'CellMerged', cellId: 'n1', reason: 'schema' },
    ],
    [
      'a value in a covered cell',
      workbook,
      cellOp('setCellValue', at('n1', 'r4', 'colD'), 'create', empty, text('hidden')),
      { code: 'CellMerged', cellId: 'n1', reason: 'covered' },
    ],
    [
      'merging a cell that has a schema',
      workbook,
      op('mergeCells', {
        tableId: 't1',
        range: { topRowId: 'r1', leftColumnId: 'colC', bottomRowId: 'r2', rightColumnId: 'colC' },
      }),
      { code: 'MergeBlocked', reason: 'schema', cellId: 'c2' },
    ],
    [
      'merging over a value',
      workbook,
      op('mergeCells', {
        tableId: 't1',
        range: { topRowId: 'r1', leftColumnId: 'colB', bottomRowId: 'r3', rightColumnId: 'colB' },
      }),
      { code: 'MergeBlocked', reason: 'hiddenValue', cellId: 'b3' },
    ],
    [
      'overlapping merges',
      workbook,
      op('mergeCells', {
        tableId: 't1',
        range: { topRowId: 'r4', leftColumnId: 'colC', bottomRowId: 'r4', rightColumnId: 'colD' },
      }),
      { code: 'MergeBlocked', reason: 'overlap' },
    ],
    [
      'merging one cell',
      workbook,
      op('mergeCells', {
        tableId: 't1',
        range: { topRowId: 'r1', leftColumnId: 'colD', bottomRowId: 'r1', rightColumnId: 'colD' },
      }),
      { code: 'MergeBlocked', reason: 'singleCell' },
    ],
    [
      'an upside-down range',
      workbook,
      op('mergeCells', {
        tableId: 't1',
        range: { topRowId: 'r2', leftColumnId: 'colA', bottomRowId: 'r1', rightColumnId: 'colA' },
      }),
      { code: 'MergeBlocked', reason: 'invertedRange' },
    ],
    [
      'a range with an unknown corner',
      workbook,
      op('mergeCells', {
        tableId: 't1',
        range: { topRowId: 'r1', leftColumnId: 'colA', bottomRowId: 'r1', rightColumnId: 'colZ' },
      }),
      { code: 'NotFound', entity: 'column', id: 'colZ' },
    ],
    [
      'unmerging a range that is not merged',
      workbook,
      op('unmergeCells', {
        tableId: 't1',
        range: { topRowId: 'r3', leftColumnId: 'colD', bottomRowId: 'r3', rightColumnId: 'colD' },
      }),
      {
        code: 'NotFound',
        entity: 'merge',
        range: { topRowId: 'r3', leftColumnId: 'colD', bottomRowId: 'r3', rightColumnId: 'colD' },
      },
    ],
    [
      'removing the edge row of a merge',
      workbook,
      op('removeRow', { tableId: 't1', index: 3, row: { id: 'r4' }, cells: [] }),
      { code: 'MergeEdge', entity: 'row', id: 'r4' },
    ],
    [
      'removing the edge column of a merge',
      workbook,
      op('removeColumn', { tableId: 't1', index: 3, column: pricesTable.columns[3], cells: [] }),
      { code: 'MergeEdge', entity: 'column', id: 'colD' },
    ],
    [
      'removing a row without all its cells',
      workbook,
      op('removeRow', { tableId: 't1', index: 1, row: { id: 'r2', height: 30 }, cells: [] }),
      { code: 'Conflict', field: 'cells' },
    ],
    [
      'removing a row at the wrong index',
      workbook,
      op('removeRow', { tableId: 't1', index: 0, row: { id: 'r2', height: 30 }, cells: [] }),
      { code: 'Conflict', field: 'index' },
    ],
    [
      'removing a changed row',
      workbook,
      op('removeRow', { tableId: 't1', index: 1, row: { id: 'r2' }, cells: [] }),
      { code: 'Conflict', field: 'row' },
    ],
    [
      'removing a changed table',
      workbook,
      op('removeTable', { index: 1, table: { ...totalsTable, name: 'Other' } }),
      { code: 'Conflict', field: 'table' },
    ],
    [
      'removing an unknown table',
      workbook,
      op('removeTable', { index: 1, table: { ...totalsTable, id: 'tX' } }),
      { code: 'NotFound', entity: 'table', id: 'tX' },
    ],
    [
      'adding a table twice',
      workbook,
      op('addTable', { index: 0, table: totalsTable }),
      { code: 'AlreadyExists', entity: 'table', id: 't2' },
    ],
    [
      'adding a table with a cell ID used elsewhere',
      workbook,
      op('addTable', { index: 0, table: { ...totalsTable, id: 't9' } }),
      { code: 'AlreadyExists', entity: 'cell', id: 'x1' },
    ],
    [
      'adding a table with a cell off the grid',
      workbook,
      op('addTable', {
        index: 0,
        table: {
          ...totalsTable,
          id: 't9',
          cells: [{ id: 'y1', rowId: 'zz', columnId: 'tot', value: empty }],
        },
      }),
      { code: 'InvalidCell', cellId: 'y1', reason: 'unknownRow' },
    ],
    [
      'adding a table past the end',
      workbook,
      op('addTable', { index: 3, table: { ...totalsTable, id: 't9', cells: [] } }),
      { code: 'InvalidIndex', index: 3, max: 2 },
    ],
    [
      'adding a column twice',
      workbook,
      op('addColumn', { tableId: 't1', index: 0, column: pricesTable.columns[0], cells: [] }),
      { code: 'AlreadyExists', entity: 'column', id: 'colA' },
    ],
    [
      'adding a column with a cell of another column',
      workbook,
      op('addColumn', {
        tableId: 't1',
        index: 0,
        column: { id: 'colY', name: 'Y', type: 'text', width: 9 },
        cells: [{ id: 'y1', rowId: 'r1', columnId: 'colA', value: empty }],
      }),
      { code: 'InvalidCell', cellId: 'y1', reason: 'wrongColumn' },
    ],
    [
      'adding a row with a cell of another row',
      workbook,
      op('addRow', {
        tableId: 't1',
        index: 0,
        row: { id: 'rY' },
        cells: [{ id: 'y1', rowId: 'r1', columnId: 'colA', value: empty }],
      }),
      { code: 'InvalidCell', cellId: 'y1', reason: 'wrongRow' },
    ],
    [
      'adding a row with two cells on one position',
      workbook,
      op('addRow', {
        tableId: 't1',
        index: 0,
        row: { id: 'rY' },
        cells: [
          { id: 'y1', rowId: 'rY', columnId: 'colA', value: empty },
          { id: 'y2', rowId: 'rY', columnId: 'colA', value: empty },
        ],
      }),
      { code: 'PositionTaken', rowId: 'rY', columnId: 'colA', cellId: 'y1' },
    ],
    [
      'adding a row into a merge with a value in it',
      workbook,
      op('addRow', {
        tableId: 't1',
        index: 3,
        row: { id: 'rY' },
        cells: [{ id: 'y1', rowId: 'rY', columnId: 'colD', value: text('x') }],
      }),
      { code: 'CellMerged', cellId: 'y1', reason: 'covered' },
    ],
    [
      'adding a row past the end',
      workbook,
      op('addRow', { tableId: 't1', index: 9, row: { id: 'rY' }, cells: [] }),
      { code: 'InvalidIndex', index: 9, max: 4 },
    ],
    [
      'adding a row to a full table',
      full,
      op('addRow', { tableId: 't2', index: 0, row: { id: 'rY' }, cells: [] }),
      { code: 'LimitExceeded', limit: 'maxRowsPerTable', max: maxRowsPerTable },
    ],
  ] as const)('rejects %s', (_name, book, operation, error) => {
    expect(applyOperation(book, operation)).toEqual({ ok: false, error });
    // Inverting an operation that does not apply fails the same way.
    expect(invertOperation(book, operation, identity)).toEqual({ ok: false, error });
  });

  it('rejects an operation that breaks the contract', () => {
    const invalid = {
      kind: 'renameTable',
      tableId: 't1',
      from: 'Prices',
      to: 'Costs',
      at: AT,
    } as unknown as Operation;
    expect(applyOperation(workbook, invalid)).toEqual({
      ok: false,
      error: { code: 'InvalidOperation', path: ['id'] },
    });
    expect(
      applyOperation(workbook, {
        ...invalid,
        id: 'op1',
        kind: 'dropWorkbook',
      } as unknown as Operation),
    ).toMatchObject({
      ok: false,
      error: { code: 'InvalidOperation' },
    });
  });

  it('compares recorded state regardless of key order', () => {
    const reordered = op('setCellStyle', {
      cell: at('c2', 'r2', 'colC'),
      presence: 'existing',
      from: { bold: true },
      to: { italic: true, bold: false },
    });
    expect(applyOperation(workbook, reordered).ok).toBe(true);
    const settingsOp = op('moveTable', { tableId: 't1', from: { y: 0, x: 0 }, to: { x: 1, y: 1 } });
    expect(applyOperation(workbook, settingsOp).ok).toBe(true);
  });
});

describe('more rules and orders', () => {
  it('appends rows, columns and tables at the end of their list', () => {
    const lastRow = op('addRow', { tableId: 't1', index: 4, row: { id: 'r5' }, cells: [] });
    expect(tableOf(applied(applyOperation(workbook, lastRow)))?.rows.at(-1)).toEqual({ id: 'r5' });
    const lastColumn = op('addColumn', {
      tableId: 't1',
      index: 4,
      column: { id: 'colE', name: 'E', type: 'text', width: 9 },
      cells: [],
    });
    expect(tableOf(applied(applyOperation(workbook, lastColumn)))?.columns.at(-1)?.id).toBe('colE');
    const lastTable = op('addTable', { index: 2, table: { ...totalsTable, id: 't9', cells: [] } });
    expect(applied(applyOperation(workbook, lastTable)).tables.at(-1)?.id).toBe('t9');
  });

  it('keeps merges in top-then-left order, so an unmerge is undone in place', () => {
    const first = {
      topRowId: 'r1',
      leftColumnId: 'colA',
      bottomRowId: 'r2',
      rightColumnId: 'colA',
    };
    const merged = applied(
      applyOperation(workbook, op('mergeCells', { tableId: 't1', range: first })),
    );
    expect(tableOf(merged)?.merges).toEqual([first, pricesTable.merges[0]]);
    const unmerge = op('unmergeCells', { tableId: 't1', range: first });
    const inverse = invertOperation(merged, unmerge, identity);
    if (!inverse.ok) throw new Error(JSON.stringify(inverse.error));
    const back = applied(
      applyOperation(applied(applyOperation(merged, unmerge)), inverse.operation),
    );
    expect(back).toStrictEqual(merged);
  });

  it('rejects two new cells with one ID', () => {
    const row = op('addRow', {
      tableId: 't1',
      index: 0,
      row: { id: 'rY' },
      cells: [
        { id: 'y1', rowId: 'rY', columnId: 'colA', value: empty },
        { id: 'y1', rowId: 'rY', columnId: 'colB', value: empty },
      ],
    });
    expect(applyOperation(workbook, row)).toEqual({
      ok: false,
      error: { code: 'AlreadyExists', entity: 'cell', id: 'y1' },
    });
  });

  it.each([
    [
      'a merge over a value',
      {
        merges: [{ topRowId: 's1', leftColumnId: 'tot', bottomRowId: 's2', rightColumnId: 'tot' }],
        cells: [{ id: 'y2', rowId: 's2', columnId: 'tot', value: num('1') }],
      },
      { code: 'CellMerged', cellId: 'y2', reason: 'covered' },
    ],
    [
      'overlapping merges',
      {
        merges: [
          { topRowId: 's1', leftColumnId: 'tot', bottomRowId: 's2', rightColumnId: 'tot' },
          { topRowId: 's2', leftColumnId: 'tot', bottomRowId: 's3', rightColumnId: 'tot' },
        ],
        cells: [],
      },
      { code: 'MergeBlocked', reason: 'overlap' },
    ],
    [
      'a repeated row ID',
      { rows: [{ id: 's1' }, { id: 's1' }], cells: [] },
      { code: 'AlreadyExists', entity: 'row', id: 's1' },
    ],
  ])('rejects a new table with %s', (_name, change, error) => {
    const table = {
      ...totalsTable,
      id: 't9',
      rows: [{ id: 's1' }, { id: 's2' }, { id: 's3' }],
      ...change,
    };
    expect(applyOperation(workbook, op('addTable', { index: 0, table }))).toEqual({
      ok: false,
      error,
    });
  });
});

describe('custom blocks', () => {
  const v1 = scaleBlock('scale', '2');
  const v2 = scaleBlock('scale', '2', '3');
  const save = (from: CustomBlock | null, to: CustomBlock | null, blockId = 'scale') =>
    op('setCustomBlock', { blockId, from, to });
  const withScale = applied(applyOperation(workbook, save(null, v1)));
  const useIn = (version: number) =>
    op('setCellSchema', {
      cell: at('b1', 'r1', 'colB'),
      presence: 'existing',
      from: null,
      to: usingSchema('scale', version),
    });
  const failure = (book: Workbook, operation: Operation) => {
    const result = applyOperation(book, operation);
    return result.ok ? undefined : result.error;
  };

  it('adds a version, and undoes it while no cell uses it', () => {
    const operation = save(v1, v2);
    const changed = applied(applyOperation(withScale, operation));
    expect(changed.customBlocks).toEqual([v2]);
    const inverse = invertOperation(withScale, operation, identity);
    if (!inverse.ok) throw new Error('no inverse');
    expect(applied(applyOperation(changed, inverse.operation))).toStrictEqual(withScale);
    // Once a cell uses version 2, the version stays.
    const used = applied(applyOperation(changed, useIn(2)));
    expect(failure(used, inverse.operation)).toEqual({
      code: 'BlockInUse',
      blockId: 'scale',
      usedBy: { kind: 'cell', cellId: 'b1' },
    });
    // A cell on version 1 keeps it, and does not hold version 2 back.
    const onFirst = applied(applyOperation(changed, useIn(1)));
    expect(failure(onFirst, inverse.operation)).toBeUndefined();
  });

  it('keeps a block while a cell or another block uses it', () => {
    const used = applied(applyOperation(withScale, useIn(1)));
    expect(failure(used, save(v1, null))).toEqual({
      code: 'BlockInUse',
      blockId: 'scale',
      usedBy: { kind: 'cell', cellId: 'b1' },
    });
    const outer = CustomBlock.parse({
      ...scaleBlock('outer', '1'),
      versions: [
        {
          version: 1,
          inputs: [{ key: 'x', type: 'any', targets: [{ nodeId: 'uses', port: 'x' }] }],
          outputs: [{ key: 'value', type: 'any', source: { nodeId: 'uses', port: 'value' } }],
          body: usingSchema('scale', 1),
        },
      ],
    });
    const nested = applied(applyOperation(withScale, save(null, outer, 'outer')));
    expect(failure(nested, save(v1, null))).toEqual({
      code: 'BlockInUse',
      blockId: 'scale',
      usedBy: { kind: 'block', blockId: 'outer' },
    });
    // Removing a block that is not there changes nothing.
    expect(applied(applyOperation(workbook, save(null, null)))).toBe(workbook);
  });

  it('refuses a schema that uses a block or version the workbook does not have', () => {
    expect(failure(withScale, useIn(2))).toEqual({
      code: 'UnknownBlock',
      blockId: 'scale',
      version: 2,
    });
    expect(failure(workbook, useIn(1))).toEqual({
      code: 'UnknownBlock',
      blockId: 'scale',
      version: 1,
    });
  });

  it('refuses changed versions, a use of itself, a wrong ID, a stale block and too many', () => {
    expect(failure(withScale, save(v1, scaleBlock('scale', '5')))).toEqual({
      code: 'InvalidBlock',
      blockId: 'scale',
      problem: { code: 'VersionsChanged' },
    });
    const selfUse = CustomBlock.parse({
      ...v2,
      versions: [
        ...v1.versions,
        {
          version: 2,
          inputs: [{ key: 'x', type: 'any', targets: [{ nodeId: 'uses', port: 'x' }] }],
          outputs: [{ key: 'value', type: 'any', source: { nodeId: 'uses', port: 'value' } }],
          body: usingSchema('scale', 1),
        },
      ],
    });
    expect(failure(withScale, save(v1, selfUse))).toEqual({
      code: 'InvalidBlock',
      blockId: 'scale',
      problem: { code: 'BlockCycle', cycle: ['scale', 'scale'] },
    });
    expect(failure(withScale, save(v1, scaleBlock('other', '2', '3')))).toEqual({
      code: 'Conflict',
      field: 'to',
    });
    expect(failure(withScale, save(null, v2))).toEqual({ code: 'Conflict', field: 'from' });
    const crowded = Workbook.parse({
      ...workbook,
      customBlocks: Array.from({ length: maxCustomBlocksPerWorkbook }, (_, index) =>
        scaleBlock(`b${String(index)}`, '1'),
      ),
    });
    expect(failure(crowded, save(null, v1))).toEqual({
      code: 'LimitExceeded',
      limit: 'maxCustomBlocksPerWorkbook',
      max: maxCustomBlocksPerWorkbook,
    });
  });
});
