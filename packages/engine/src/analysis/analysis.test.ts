import { CellId, Operation, Workbook, type CellValue } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { applyOperation } from '../operations/apply.js';
import { defaultEvaluationLimits } from '../schema/evaluate.js';
import { initialEvaluationState, recomputeWorkbook } from '../workbook/recompute.js';
import type { WorkbookEvaluationState } from '../workbook/types.js';
import { analyzeChange } from './analyze.js';
import { changedCellsOf } from './changed-cells.js';
import { dryRun } from './dry-run.js';
import { suggestionFor } from './schema-check.js';
import { DIAGNOSTIC_CODES, type ChangeDiagnostic, type DryRunResult } from './types.js';

// ---- fixtures ----------------------------------------------------------------------------
// Prices: columns Item (text), Price (number), Qty (number); rows r1..r3.
// Totals: column Total (number); rows s1..s3.
//   total1 = price1 × qty1 (stored 6)    total2 = total1 (stored 6)
//   total3 sends price2 to qty3 (qty3 stores the sent 4)

const AT = '2026-12-22T10:00:00Z';
const num = (value: string): CellValue => ({ type: 'number', value });
const text = (value: string): CellValue => ({ type: 'text', value });
const empty: CellValue = { type: 'empty' };

/** Freezes a value and everything inside it, so any mutation throws. */
const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
};

const node = (
  id: string,
  kind: string,
  config: unknown,
  inputs: readonly string[] = [],
): Record<string, unknown> => ({
  id,
  kind,
  kindVersion: 1,
  inputs: inputs.map((key) => ({ key, type: 'any' })),
  outputs: [],
  config,
});
const target = (id: string) => ({ kind: 'cell', id, label: id });
const ref = (nodeId: string, cellId: string) => node(nodeId, 'cellRef', { ref: target(cellId) });
const edge = (from: string, fromPort: string, to: string, toPort: string) => ({
  from: { nodeId: from, port: fromPort },
  to: { nodeId: to, port: toPort },
});
const schema = (nodes: unknown[], edges: unknown[] = []) => ({ schemaVersion: 1, nodes, edges });
const copyOf = (cellId: string) => schema([ref('r', cellId)]);
const productOf = (a: string, b: string) =>
  schema(
    [ref('a', a), ref('b', b), node('op', 'math', { op: 'multiply' })],
    [edge('a', 'value', 'op', 'left'), edge('b', 'value', 'op', 'right')],
  );
const sendFrom = (from: string, to: string) =>
  schema(
    [ref('src', from), node('send', 'sendToCell', { target: target(to) })],
    [edge('src', 'value', 'send', 'value')],
  );
/** One node feeding the math `left` input of a node `op` (and a constant 1 its `right`). */
const intoMath = (source: Record<string, unknown>, port = 'value') =>
  schema(
    [source, node('one', 'constant', { value: num('1') }), node('op', 'math', { op: 'add' })],
    [edge(String(source['id']), port, 'op', 'left'), edge('one', 'value', 'op', 'right')],
  );

interface CellSpec {
  readonly id: string;
  readonly value?: CellValue;
  readonly schema?: unknown;
}
const COLUMNS: Record<string, { table: string; name: string; type: string }> = {
  item: { table: 'prices', name: 'Item', type: 'text' },
  price: { table: 'prices', name: 'Price', type: 'number' },
  qty: { table: 'prices', name: 'Qty', type: 'number' },
  total: { table: 'totals', name: 'Total', type: 'number' },
};
const placeOf = (id: string) => {
  const [, column = '', row = ''] = /^([a-z]+)(\d+)$/.exec(id) ?? [];
  const table = COLUMNS[column]?.table ?? '';
  return { column, row: `${table === 'totals' ? 's' : 'r'}${row}`, table };
};

const FIXTURE: readonly CellSpec[] = [
  { id: 'item1', value: text('Tea') },
  { id: 'price1', value: num('2') },
  { id: 'qty1', value: num('3') },
  { id: 'price2', value: num('4') },
  { id: 'qty2', value: num('5') },
  { id: 'qty3', value: num('4') },
  { id: 'total1', value: num('6'), schema: productOf('price1', 'qty1') },
  { id: 'total2', value: num('6'), schema: copyOf('total1') },
  { id: 'total3', schema: sendFrom('price2', 'qty3') },
];

/** The fixture with some cells replaced or added (by ID). */
const bookOf = (changes: readonly CellSpec[] = []): Workbook => {
  const specs = new Map(FIXTURE.map((spec) => [spec.id, spec]));
  for (const spec of changes) specs.set(spec.id, spec);
  const cellsIn = (table: string) =>
    [...specs.values()]
      .filter((spec) => placeOf(spec.id).table === table)
      .sort((a, b) => {
        const pa = placeOf(a.id);
        const pb = placeOf(b.id);
        const columns = Object.keys(COLUMNS);
        return pa.row === pb.row
          ? columns.indexOf(pa.column) - columns.indexOf(pb.column)
          : pa.row < pb.row
            ? -1
            : 1;
      })
      .map((spec) => ({
        id: spec.id,
        rowId: placeOf(spec.id).row,
        columnId: placeOf(spec.id).column,
        value: spec.value ?? empty,
        ...(spec.schema === undefined ? {} : { schema: spec.schema }),
      }));
  const tableOf = (id: string, name: string, rowPrefix: string, x: number) => ({
    id,
    name,
    position: { x, y: 0 },
    size: { width: 400, height: 300 },
    columns: Object.entries(COLUMNS)
      .filter(([, column]) => column.table === id)
      .map(([columnId, column]) => ({
        id: columnId,
        name: column.name,
        type: column.type,
        width: 100,
      })),
    rows: [1, 2, 3].map((n) => ({ id: `${rowPrefix}${String(n)}` })),
    cells: cellsIn(id),
  });
  return deepFreeze(
    Workbook.parse({
      id: 'wb1',
      workspaceId: 'ws1',
      name: 'Budget',
      schemaVersion: 1,
      revision: 3,
      tables: [tableOf('prices', 'Prices', 'r', 0), tableOf('totals', 'Totals', 's', 500)],
    }),
  );
};
const BOOK = bookOf();

const op = (kind: string, fields: Record<string, unknown>): Operation =>
  deepFreeze(Operation.parse({ id: 'op1', at: AT, kind, ...fields }));

const cellIn = (book: Workbook, id: string) => {
  for (const table of book.tables) {
    const cell = table.cells.find((candidate) => candidate.id === id);
    if (cell !== undefined) return { table, cell };
  }
  throw new Error(`no cell ${id}`);
};
const address = (book: Workbook, id: string) => {
  const { table, cell } = cellIn(book, id);
  return { tableId: table.id, cellId: cell.id, rowId: cell.rowId, columnId: cell.columnId };
};
const setValue = (id: string, to: CellValue, book: Workbook = BOOK) =>
  op('setCellValue', {
    cell: address(book, id),
    presence: 'existing',
    from: cellIn(book, id).cell.value,
    to,
  });
const setSchema = (id: string, to: unknown, book: Workbook = BOOK) =>
  op('setCellSchema', {
    cell: address(book, id),
    presence: 'existing',
    from: cellIn(book, id).cell.schema ?? null,
    to,
  });
const tableNamed = (book: Workbook, id: string) => {
  const table = book.tables.find((candidate) => candidate.id === id);
  if (table === undefined) throw new Error(`no table ${id}`);
  return table;
};
const removeRow = (tableId: string, rowId: string, book: Workbook = BOOK) => {
  const table = tableNamed(book, tableId);
  return op('removeRow', {
    tableId,
    row: table.rows.find((row) => row.id === rowId),
    index: table.rows.findIndex((row) => row.id === rowId),
    cells: table.cells.filter((cell) => cell.rowId === rowId),
  });
};
const removeTable = (tableId: string, book: Workbook = BOOK) =>
  op('removeTable', {
    table: tableNamed(book, tableId),
    index: book.tables.findIndex((table) => table.id === tableId),
  });
const changeType = (columnId: string, from: string, to: string) =>
  op('changeColumnType', { tableId: placeOfColumn(columnId), columnId, from, to });
const placeOfColumn = (columnId: string) => COLUMNS[columnId]?.table ?? '';

const environment = deepFreeze({
  external: {},
  now: AT,
  limits: defaultEvaluationLimits(() => 0),
});
const context = (state: WorkbookEvaluationState = initialEvaluationState) =>
  deepFreeze({ state, environment });

const ids = (list: readonly string[]) => list.map((id) => CellId.parse(id));

type DryRunDone = Extract<DryRunResult, { ok: true }>;
const ran = (result: DryRunResult): DryRunDone => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result;
};
const codes = (diagnostics: readonly ChangeDiagnostic[]) => diagnostics.map((d) => d.code);
const only = <C extends ChangeDiagnostic['code']>(
  diagnostics: readonly ChangeDiagnostic[],
  code: C,
): Extract<ChangeDiagnostic, { code: C }>[] =>
  diagnostics.filter((d): d is Extract<ChangeDiagnostic, { code: C }> => d.code === code);

// ---- dryRun ------------------------------------------------------------------------------

describe('dryRun', () => {
  it('applies the operation and recomputes the changed cell and its dependents', () => {
    const result = ran(dryRun(BOOK, setValue('price1', num('10')), context()));
    expect(result.changed).toEqual(ids(['price1']));
    expect(result.recompute.order).toEqual(ids(['price1', 'total1', 'total2']));
    expect(result.recompute.cells['total1']?.value).toEqual(num('30'));
    expect(result.recompute.cells['total2']?.value).toEqual(num('30'));
    // price1 already stores its new value: only the computed cells change.
    expect(result.recompute.changedCells).toEqual(ids(['total1', 'total2']));
    // The workbook is the applied one; recomputed values are for the host to store.
    expect(cellIn(result.workbook, 'price1').cell.value).toEqual(num('10'));
    expect(cellIn(result.workbook, 'total1').cell.value).toEqual(num('6'));
  });

  it('never mutates the workbook, the operation, the state or the environment', () => {
    const snapshot = JSON.stringify(BOOK);
    // Everything passed in is deeply frozen: a mutation would throw.
    const result = ran(dryRun(BOOK, removeRow('prices', 'r1'), context()));
    expect(JSON.stringify(BOOK)).toBe(snapshot);
    expect(result.workbook).not.toBe(BOOK);
    expect(cellIn(BOOK, 'price1').cell.value).toEqual(num('2'));
  });

  it('gives exactly what applying and recomputing by hand gives', () => {
    const operation = setSchema('total2', productOf('price2', 'qty2'));
    const applied = applyOperation(BOOK, operation);
    if (!applied.ok) throw new Error('expected the operation to apply');
    const byHand = recomputeWorkbook(
      applied.workbook,
      ids(['total2']),
      initialEvaluationState,
      environment,
    );
    const result = ran(dryRun(BOOK, operation, context()));
    expect(result.recompute).toEqual(byHand);
    expect(result.recompute.cells['total2']?.value).toEqual(num('20'));
  });

  it('returns the operation error when the operation would be rejected', () => {
    const stale = op('setCellValue', {
      cell: address(BOOK, 'price1'),
      presence: 'existing',
      from: num('99'),
      to: num('1'),
    });
    expect(dryRun(BOOK, stale, context())).toEqual({
      ok: false,
      error: { code: 'Conflict', field: 'from' },
    });
  });

  it('returns the cycle when the result would have one', () => {
    const result = dryRun(BOOK, setSchema('price1', copyOf('total2')), context());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CycleDetected');
    if (result.error.code !== 'CycleDetected') return;
    expect(result.error.cycle.map((label) => `${label.tableName}!${label.columnName}`)).toEqual([
      'Prices!Price',
      'Totals!Total',
      'Totals!Total',
      'Prices!Price',
    ]);
  });

  it('recomputes the dependents of deleted cells: broken references keep the last good value', () => {
    const result = ran(dryRun(BOOK, removeRow('prices', 'r1'), context()));
    expect(result.changed).toEqual(ids(['item1', 'price1', 'qty1']));
    expect(result.recompute.order).toEqual(ids(['total1', 'total2']));
    const total1 = result.recompute.cells['total1'];
    expect(total1?.value).toEqual(num('6'));
    expect(total1?.errors.map((error) => error.code)).toEqual([
      'BrokenReference',
      'BrokenReference',
    ]);
    expect(result.recompute.cells['total2']?.warnings).toEqual([
      { code: 'StaleInput', sources: ['total1'] },
    ]);
  });

  it('uses the state it is given and returns the next one', () => {
    const state = deepFreeze({ effects: {}, problems: { total1: 'errored' as const } });
    const result = ran(dryRun(BOOK, setValue('price2', num('8')), context(state)));
    // price2 feeds total3, which sends it on to qty3.
    expect(result.recompute.order).toEqual(ids(['price2', 'total3', 'qty3']));
    expect(result.recompute.cells['qty3']?.value).toEqual(num('8'));
    expect(result.recompute.state.problems).toEqual({ total1: 'errored' });
  });

  it('starts no recompute for changes that touch no value', () => {
    const rename = op('renameTable', { tableId: 'prices', from: 'Prices', to: 'Costs' });
    const result = ran(dryRun(BOOK, rename, context()));
    expect(result.changed).toEqual([]);
    expect(result.recompute.order).toEqual([]);
    expect(tableNamed(result.workbook, 'prices').name).toBe('Costs');
  });
});

// ---- changedCellsOf ----------------------------------------------------------------------

describe('changedCellsOf', () => {
  const price1 = address(BOOK, 'price1');
  const cases: readonly [string, Operation, readonly string[]][] = [
    ['setCellValue', setValue('price1', num('1')), ['price1']],
    ['setCellSchema', setSchema('price1', copyOf('qty1')), ['price1']],
    [
      'setCellSettings',
      op('setCellSettings', {
        cell: price1,
        presence: 'existing',
        from: null,
        to: {
          paused: true,
          triggerOnDependencyChange: true,
          webhookTrigger: false,
          historyEnabled: true,
        },
      }),
      [],
    ],
    [
      'setCellStyle',
      op('setCellStyle', { cell: price1, presence: 'existing', from: null, to: { bold: true } }),
      [],
    ],
    ['removeTable', removeTable('totals'), ['total1', 'total2', 'total3']],
    [
      'addTable',
      op('addTable', { table: tableNamed(BOOK, 'totals'), index: 0 }),
      ['total1', 'total2', 'total3'],
    ],
    ['removeRow', removeRow('prices', 'r2'), ['price2', 'qty2']],
    [
      'addRow',
      op('addRow', {
        tableId: 'prices',
        row: { id: 'r9' },
        index: 3,
        cells: [{ id: 'z9', rowId: 'r9', columnId: 'qty', value: num('1') }],
      }),
      ['z9'],
    ],
    [
      'removeColumn',
      op('removeColumn', {
        tableId: 'prices',
        column: tableNamed(BOOK, 'prices').columns[2],
        index: 2,
        cells: tableNamed(BOOK, 'prices').cells.filter((cell) => cell.columnId === 'qty'),
      }),
      ['qty1', 'qty2', 'qty3'],
    ],
    [
      'addColumn',
      op('addColumn', {
        tableId: 'prices',
        column: { id: 'note', name: 'Note', type: 'text', width: 80 },
        index: 3,
        cells: [],
      }),
      [],
    ],
    ['renameTable', op('renameTable', { tableId: 'prices', from: 'Prices', to: 'P' }), []],
    [
      'moveTable',
      op('moveTable', { tableId: 'prices', from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }),
      [],
    ],
    [
      'resizeTable',
      op('resizeTable', {
        tableId: 'prices',
        from: { width: 400, height: 300 },
        to: { width: 1, height: 1 },
      }),
      [],
    ],
    [
      'renameColumn',
      op('renameColumn', { tableId: 'prices', columnId: 'qty', from: 'Qty', to: 'Count' }),
      [],
    ],
    ['changeColumnType', changeType('qty', 'number', 'text'), []],
    [
      'setColumnWidth',
      op('setColumnWidth', { tableId: 'prices', columnId: 'qty', from: 100, to: 50 }),
      [],
    ],
    [
      'setColumnFormat',
      op('setColumnFormat', { tableId: 'prices', columnId: 'qty', from: null, to: '0.0' }),
      [],
    ],
    ['renameRow', op('renameRow', { tableId: 'prices', rowId: 'r1', from: null, to: 'First' }), []],
    [
      'setRowHeight',
      op('setRowHeight', { tableId: 'prices', rowId: 'r1', from: null, to: 40 }),
      [],
    ],
    [
      'mergeCells',
      op('mergeCells', {
        tableId: 'totals',
        range: { topRowId: 's1', leftColumnId: 'total', bottomRowId: 's2', rightColumnId: 'total' },
      }),
      [],
    ],
    [
      'unmergeCells',
      op('unmergeCells', {
        tableId: 'totals',
        range: { topRowId: 's1', leftColumnId: 'total', bottomRowId: 's2', rightColumnId: 'total' },
      }),
      [],
    ],
    // Saving a block changes no cell: cells move to a new version only by setCellSchema.
    [
      'setCustomBlock',
      op('setCustomBlock', {
        blockId: 'id',
        from: null,
        to: {
          id: 'id',
          name: 'Same',
          versions: [
            {
              version: 1,
              inputs: [],
              outputs: [{ key: 'value', type: 'any', source: { nodeId: 'r', port: 'value' } }],
              body: copyOf('qty1'),
            },
          ],
        },
      }),
      [],
    ],
  ];

  it('covers every operation kind', () => {
    expect(new Set(cases.map(([kind]) => kind))).toEqual(
      new Set(Operation.options.map((o) => o.shape.kind.value)),
    );
  });

  it.each(cases)('%s', (_kind, operation, expected) => {
    expect(changedCellsOf(operation)).toEqual(ids(expected));
  });

  it('sorts the cells and drops repeats', () => {
    const row = op('addRow', {
      tableId: 'prices',
      row: { id: 'r9' },
      index: 3,
      cells: [
        { id: 'z9', rowId: 'r9', columnId: 'item', value: empty },
        { id: 'a9', rowId: 'r9', columnId: 'qty', value: empty },
        { id: 'z9', rowId: 'r9', columnId: 'price', value: empty },
      ],
    });
    expect(changedCellsOf(row)).toEqual(ids(['a9', 'z9']));
  });
});

// ---- analyzeChange -----------------------------------------------------------------------

describe('analyzeChange', () => {
  it('lists the affected cells in recompute order for a harmless change', () => {
    expect(analyzeChange(BOOK, setValue('price1', num('10')))).toEqual({
      canApply: true,
      diagnostics: [
        { severity: 'info', code: 'AFFECTED_CELLS', cells: ['price1', 'total1', 'total2'] },
      ],
    });
  });

  it('puts changed cells outside the graph first, and lists no cells for a style change', () => {
    const analysis = analyzeChange(BOOK, setValue('item1', text('Coffee')));
    expect(only(analysis.diagnostics, 'AFFECTED_CELLS')[0]?.cells).toEqual(['item1']);
    const style = op('setCellStyle', {
      cell: address(BOOK, 'total1'),
      presence: 'existing',
      from: null,
      to: { bold: true },
    });
    expect(analyzeChange(BOOK, style).diagnostics).toEqual([
      { severity: 'info', code: 'AFFECTED_CELLS', cells: [] },
    ]);
  });

  it('reports a rejected operation and nothing else', () => {
    const missing = op('renameTable', { tableId: 'nope', from: 'A', to: 'B' });
    expect(analyzeChange(BOOK, missing)).toEqual({
      canApply: false,
      diagnostics: [
        {
          severity: 'error',
          code: 'OPERATION_REJECTED',
          error: { code: 'NotFound', entity: 'table', id: 'nope' },
        },
      ],
    });
  });

  it('reports a duplicate cell ID in the result', () => {
    const duplicated = deepFreeze(
      Workbook.parse({
        ...BOOK,
        tables: BOOK.tables.map((table) =>
          table.id === 'totals'
            ? { ...table, cells: [...table.cells, { ...cellIn(BOOK, 'total1').cell, id: 'item1' }] }
            : table,
        ),
      }),
    );
    // A rename does not look at cells, so it applies to the already broken workbook.
    const rename = op('renameTable', { tableId: 'prices', from: 'Prices', to: 'P' });
    expect(analyzeChange(duplicated, rename)).toEqual({
      canApply: false,
      diagnostics: [
        {
          severity: 'error',
          code: 'INVALID_WORKBOOK',
          error: { code: 'InvalidWorkbook', reason: 'duplicateCell', cellId: 'item1' },
        },
      ],
    });
  });

  describe('cycles', () => {
    it('reports a new workbook cycle by display names, and no affected cells', () => {
      const analysis = analyzeChange(BOOK, setSchema('price1', copyOf('total2')));
      expect(analysis.canApply).toBe(false);
      expect(codes(analysis.diagnostics)).toEqual(['WORKBOOK_CYCLE']);
      const [cycle] = only(analysis.diagnostics, 'WORKBOOK_CYCLE');
      expect(cycle?.introduced).toBe(true);
      expect(
        cycle?.cycle.map(
          (label) => `${label.tableName}!${label.columnName}${String(label.rowNumber)}`,
        ),
      ).toEqual(['Prices!Price1', 'Totals!Total1', 'Totals!Total2', 'Prices!Price1']);
    });

    it('marks a cycle the workbook already had as not introduced', () => {
      const cyclic = bookOf([{ id: 'price1', value: num('2'), schema: copyOf('total2') }]);
      const analysis = analyzeChange(cyclic, setValue('qty2', num('6'), cyclic));
      const [cycle] = only(analysis.diagnostics, 'WORKBOOK_CYCLE');
      expect(cycle?.introduced).toBe(false);
      expect(analysis.canApply).toBe(false);
    });

    it('marks a different cycle as introduced', () => {
      const cyclic = bookOf([{ id: 'price1', value: num('2'), schema: copyOf('total2') }]);
      // Replaces the cycle price1 → total1 → total2 → price1 with price1 → total1 → price1.
      const analysis = analyzeChange(cyclic, setSchema('price1', copyOf('total1'), cyclic));
      const [cycle] = only(analysis.diagnostics, 'WORKBOOK_CYCLE');
      expect(cycle?.cycle.map((label) => label.cellId)).toEqual(['price1', 'total1', 'price1']);
      expect(cycle?.introduced).toBe(true);
    });

    it('reports a new cycle inside a cell schema', () => {
      const looped = schema(
        [node('x', 'math', { op: 'abs' }), node('y', 'math', { op: 'abs' })],
        [edge('x', 'value', 'y', 'value'), edge('y', 'value', 'x', 'value')],
      );
      const analysis = analyzeChange(BOOK, setSchema('total1', looped));
      expect(only(analysis.diagnostics, 'SCHEMA_CYCLE')).toEqual([
        {
          severity: 'warning',
          code: 'SCHEMA_CYCLE',
          cellId: 'total1',
          path: [],
          cycle: ['x', 'y', 'x'],
        },
      ]);
      expect(analysis.canApply).toBe(true);
    });

    it('reports a cycle inside a body with its path, once', () => {
      const body = schema(
        [node('x', 'math', { op: 'abs' }), node('y', 'math', { op: 'abs' })],
        [edge('x', 'value', 'y', 'value'), edge('y', 'value', 'x', 'value')],
      );
      const looped = schema([node('m', 'repeat', { iterations: 2, body })]);
      const first = analyzeChange(BOOK, setSchema('total1', looped));
      expect(only(first.diagnostics, 'SCHEMA_CYCLE')).toMatchObject([
        { cellId: 'total1', path: ['m'], cycle: ['x', 'y', 'x'] },
      ]);
      // Already there: changing the cell again reports nothing new.
      const book = bookOf([{ id: 'total1', value: num('6'), schema: looped }]);
      const again = schema([...looped.nodes, node('note', 'comment', { text: 'hi' })]);
      expect(
        only(analyzeChange(book, setSchema('total1', again, book)).diagnostics, 'SCHEMA_CYCLE'),
      ).toEqual([]);
    });
  });

  describe('broken references', () => {
    it('reports references to cells a removed row takes away', () => {
      const analysis = analyzeChange(BOOK, removeRow('prices', 'r1'));
      expect(analysis.canApply).toBe(true);
      expect(only(analysis.diagnostics, 'BROKEN_REFERENCE')).toEqual([
        {
          severity: 'warning',
          code: 'BROKEN_REFERENCE',
          cellId: 'total1',
          nodeId: 'a',
          via: 'cellRef',
          ref: target('price1'),
          missing: 'cell',
        },
        {
          severity: 'warning',
          code: 'BROKEN_REFERENCE',
          cellId: 'total1',
          nodeId: 'b',
          via: 'cellRef',
          ref: target('qty1'),
          missing: 'cell',
        },
      ]);
      expect(only(analysis.diagnostics, 'AFFECTED_CELLS')[0]?.cells).toEqual(['total1', 'total2']);
    });

    it('reports an effect whose target goes away', () => {
      const analysis = analyzeChange(BOOK, removeRow('prices', 'r3'));
      expect(only(analysis.diagnostics, 'BROKEN_REFERENCE')).toEqual([
        {
          severity: 'warning',
          code: 'BROKEN_REFERENCE',
          cellId: 'total3',
          nodeId: 'send',
          via: 'sendToCell',
          ref: target('qty3'),
          missing: 'cell',
        },
      ]);
    });

    it('reports a new reference to a cell that does not exist', () => {
      const analysis = analyzeChange(BOOK, setSchema('total2', copyOf('ghost')));
      expect(only(analysis.diagnostics, 'BROKEN_REFERENCE')).toMatchObject([
        { cellId: 'total2', nodeId: 'r', ref: target('ghost'), missing: 'cell' },
      ]);
    });

    it('reports a broken style target and the row or column part that is missing', () => {
      const paint = schema([
        node('p', 'setStyle', { target: target('price9'), style: { bold: true } }),
      ]);
      const analysis = analyzeChange(BOOK, setSchema('total2', paint));
      expect(only(analysis.diagnostics, 'BROKEN_REFERENCE')).toMatchObject([
        { cellId: 'total2', nodeId: 'p', via: 'setStyle', missing: 'cell' },
      ]);

      // A listed cell whose row is gone (a workbook saved that way).
      const orphan = deepFreeze(
        Workbook.parse({
          ...BOOK,
          tables: BOOK.tables.map((table) =>
            table.id === 'prices'
              ? {
                  ...table,
                  cells: [
                    ...table.cells,
                    { id: 'lost', rowId: 'r7', columnId: 'qty', value: num('1') },
                  ],
                }
              : table,
          ),
        }),
      );
      const analysisOfOrphan = analyzeChange(orphan, setSchema('total2', copyOf('lost'), orphan));
      expect(only(analysisOfOrphan.diagnostics, 'BROKEN_REFERENCE')).toMatchObject([
        { cellId: 'total2', ref: target('lost'), missing: 'row' },
      ]);
    });

    it('does not repeat references that were already broken', () => {
      const book = bookOf([{ id: 'total2', value: num('6'), schema: copyOf('ghost') }]);
      expect(
        only(
          analyzeChange(book, setValue('price1', num('1'), book)).diagnostics,
          'BROKEN_REFERENCE',
        ),
      ).toEqual([]);
      // A changed schema that keeps the same broken reference (same node, same missing part).
      const renamed = schema([ref('r', 'ghost'), node('c', 'comment', { text: 'x' })]);
      expect(
        only(
          analyzeChange(book, setSchema('total2', renamed, book)).diagnostics,
          'BROKEN_REFERENCE',
        ),
      ).toEqual([]);
    });

    it('ignores cells that are deleted themselves', () => {
      const analysis = analyzeChange(BOOK, removeTable('totals'));
      expect(only(analysis.diagnostics, 'BROKEN_REFERENCE')).toEqual([]);
    });
  });

  describe('type mismatches', () => {
    it('reports a text column feeding a math input, suggesting a convert to number', () => {
      const analysis = analyzeChange(BOOK, setSchema('total2', productOf('item1', 'qty1')));
      expect(analysis.canApply).toBe(true);
      expect(only(analysis.diagnostics, 'TYPE_MISMATCH')).toEqual([
        {
          severity: 'warning',
          code: 'TYPE_MISMATCH',
          cellId: 'total2',
          path: [],
          from: { nodeId: 'a', port: 'value' },
          to: { nodeId: 'op', port: 'left' },
          produced: ['text'],
          accepted: ['number', 'currency'],
          suggestion: { insert: 'convert', to: 'number' },
        },
      ]);
    });

    it('reports mismatches a column type change creates in cells that read the column', () => {
      const analysis = analyzeChange(BOOK, changeType('price', 'number', 'datetime'));
      expect(only(analysis.diagnostics, 'TYPE_MISMATCH')).toEqual([
        {
          severity: 'warning',
          code: 'TYPE_MISMATCH',
          cellId: 'total1',
          path: [],
          from: { nodeId: 'a', port: 'value' },
          to: { nodeId: 'op', port: 'left' },
          produced: ['datetime'],
          accepted: ['number', 'currency'],
        },
      ]);
      // A type the input accepts is fine.
      expect(
        only(
          analyzeChange(BOOK, changeType('qty', 'number', 'currency')).diagnostics,
          'TYPE_MISMATCH',
        ),
      ).toEqual([]);
    });

    it('does not repeat mismatches the workbook already had', () => {
      const book = bookOf([{ id: 'total2', value: num('6'), schema: productOf('item1', 'qty1') }]);
      expect(
        only(analyzeChange(book, changeType('qty', 'number', 'text')).diagnostics, 'TYPE_MISMATCH'),
      ).toMatchObject([
        { cellId: 'total1', to: { nodeId: 'op', port: 'right' } },
        { cellId: 'total2', to: { nodeId: 'op', port: 'right' } },
      ]);
      expect(
        only(analyzeChange(book, setValue('price1', num('1'), book)).diagnostics, 'TYPE_MISMATCH'),
      ).toEqual([]);
    });

    it('checks constants, registry outputs and Empty', () => {
      const flagged = (source: Record<string, unknown>, port?: string) =>
        only(
          analyzeChange(BOOK, setSchema('total2', intoMath(source, port))).diagnostics,
          'TYPE_MISMATCH',
        );
      expect(
        flagged(node('k', 'constant', { value: { type: 'boolean', value: true } })),
      ).toMatchObject([{ produced: ['boolean'], suggestion: { insert: 'convert', to: 'number' } }]);
      // An Empty constant gives an Empty result, never a type error.
      expect(flagged(node('k', 'constant', { value: empty }))).toEqual([]);
      // clock produces a datetime, which no conversion turns into a number or currency.
      const [clock] = flagged(node('k', 'clock', {}));
      expect(clock).toMatchObject({ produced: ['datetime'] });
      expect(clock).not.toHaveProperty('suggestion');
      // A comparison produces a boolean.
      expect(flagged(node('k', 'logic', { op: 'not' }))).toMatchObject([{ produced: ['boolean'] }]);
      // ifEmpty produces any type: nothing certain to report.
      expect(flagged(node('k', 'ifEmpty', {}))).toEqual([]);
      // A node that cannot run (bad config) has outputs of any type.
      // (convert to array passes the contracts schema but not the block's own config check.)
      const brokenConvert = {
        ...node('k', 'convert', { to: 'array' }),
        outputs: [{ key: 'value', type: 'text' }],
      };
      expect(flagged(brokenConvert)).toEqual([]);
    });

    it('knows the ports of repeat, map, bodyInput, httpGet and notify', () => {
      const flagged = (nodes: unknown[], edges: unknown[]) =>
        only(
          analyzeChange(BOOK, setSchema('total2', schema(nodes, edges))).diagnostics,
          'TYPE_MISMATCH',
        );
      const body = schema([node('i', 'bodyInput', { source: 'index' })]);
      // repeat: `values` is an array, `value` any.
      expect(
        flagged(
          [node('rp', 'repeat', { iterations: 2, body }), node('op', 'math', { op: 'abs' })],
          [edge('rp', 'values', 'op', 'value')],
        ),
      ).toMatchObject([{ produced: ['array'], accepted: ['number', 'currency'] }]);
      expect(
        flagged(
          [node('rp', 'repeat', { iterations: 2, body }), node('op', 'math', { op: 'abs' })],
          [edge('rp', 'value', 'op', 'value')],
        ),
      ).toEqual([]);
      // map takes an array and makes one.
      const [notArray] = flagged(
        [node('k', 'constant', { value: num('3') }), node('mp', 'map', { body })],
        [edge('k', 'value', 'mp', 'array')],
      );
      expect(notArray).toMatchObject({ produced: ['number'], accepted: ['array'] });
      expect(notArray).not.toHaveProperty('suggestion');
      expect(
        flagged(
          [ref('a', 'qty1'), node('mp', 'map', { body }), node('op', 'aggregate', { op: 'sum' })],
          [edge('mp', 'value', 'op', 'values')],
        ),
      ).toEqual([]);
      // httpGet and notify: only inputs used as placeholders must be text-convertible.
      const array = node('arr', 'repeat', { iterations: 1, body });
      const get = node(
        'get',
        'httpGet',
        { urlTemplate: 'https://api.example.com/q?x={q}', cacheTtlSeconds: 0 },
        ['q', 'unused'],
      );
      expect(flagged([array, get], [edge('arr', 'values', 'get', 'q')])).toMatchObject([
        { to: { nodeId: 'get', port: 'q' }, produced: ['array'] },
      ]);
      expect(flagged([array, get], [edge('arr', 'values', 'get', 'unused')])).toEqual([]);
      const tell = node(
        'tell',
        'notify',
        { channel: 'inApp', message: 'Total {t}', recipients: ['m1'] },
        ['t'],
      );
      expect(flagged([array, tell], [edge('arr', 'values', 'tell', 't')])).toMatchObject([
        { to: { nodeId: 'tell', port: 't' } },
      ]);
      // Other fixed ports accept any type.
      expect(
        flagged(
          [array, node('send', 'sendToCell', { target: target('qty2') })],
          [edge('arr', 'values', 'send', 'value')],
        ),
      ).toEqual([]);
    });

    it('checks bodies and names the path to them', () => {
      const body = schema(
        [node('i', 'bodyInput', { source: 'index' }), node('n', 'logic', { op: 'not' })],
        [edge('i', 'value', 'n', 'value')],
      );
      const inner = schema([node('deep', 'repeat', { iterations: 1, body })]);
      const outer = schema([node('m', 'repeat', { iterations: 1, body: inner })]);
      expect(
        only(analyzeChange(BOOK, setSchema('total2', outer)).diagnostics, 'TYPE_MISMATCH'),
      ).toEqual([
        {
          severity: 'warning',
          code: 'TYPE_MISMATCH',
          cellId: 'total2',
          path: ['m', 'deep'],
          from: { nodeId: 'i', port: 'value' },
          to: { nodeId: 'n', port: 'value' },
          produced: ['number'],
          accepted: ['boolean'],
          suggestion: { insert: 'convert', to: 'boolean' },
        },
      ]);
      // item and previous carry any type.
      const anyBody = schema(
        [node('i', 'bodyInput', { source: 'item' }), node('n', 'logic', { op: 'not' })],
        [edge('i', 'value', 'n', 'value')],
      );
      expect(
        only(
          analyzeChange(
            BOOK,
            setSchema('total2', schema([node('m', 'repeat', { iterations: 1, body: anyBody })])),
          ).diagnostics,
          'TYPE_MISMATCH',
        ),
      ).toEqual([]);
    });

    it('accepts any type at the inputs of an external block that cannot run', () => {
      const body = schema([node('i', 'bodyInput', { source: 'index' })]);
      const get = node(
        'get',
        'httpGet',
        { urlTemplate: 'https://{q}.example.com/', cacheTtlSeconds: 0 },
        ['q'],
      );
      const nodes = [node('arr', 'repeat', { iterations: 1, body }), get];
      const analysis = analyzeChange(
        BOOK,
        setSchema('total2', schema(nodes, [edge('arr', 'values', 'get', 'q')])),
      );
      expect(only(analysis.diagnostics, 'TYPE_MISMATCH')).toEqual([]);
    });

    it('checks sibling bodies in node order', () => {
      const body = schema(
        [node('i', 'bodyInput', { source: 'index' }), node('n', 'logic', { op: 'not' })],
        [edge('i', 'value', 'n', 'value')],
      );
      const two = schema([
        node('m1', 'repeat', { iterations: 1, body }),
        node('m2', 'repeat', { iterations: 1, body }),
      ]);
      const found = only(
        analyzeChange(BOOK, setSchema('total2', two)).diagnostics,
        'TYPE_MISMATCH',
      ).map((d) => d.path);
      expect(found).toEqual([['m1'], ['m2']]);
    });

    it('reports a mismatch when a missing cell comes back with a type the input refuses', () => {
      const book = bookOf([{ id: 'total2', value: num('6'), schema: productOf('item9', 'qty1') }]);
      const restore = op('addRow', {
        tableId: 'prices',
        row: { id: 'r4' },
        index: 3,
        cells: [{ id: 'item9', rowId: 'r4', columnId: 'item', value: text('Milk') }],
      });
      expect(only(analyzeChange(book, restore).diagnostics, 'TYPE_MISMATCH')).toMatchObject([
        { cellId: 'total2', from: { nodeId: 'a' }, produced: ['text'] },
      ]);
    });

    it('knows that map makes an array', () => {
      const body = schema([node('i', 'bodyInput', { source: 'item' })]);
      const mapped = schema(
        [node('mp', 'map', { body }), node('op', 'math', { op: 'abs' })],
        [edge('mp', 'value', 'op', 'value')],
      );
      expect(
        only(analyzeChange(BOOK, setSchema('total2', mapped)).diagnostics, 'TYPE_MISMATCH'),
      ).toMatchObject([{ from: { nodeId: 'mp' }, produced: ['array'] }]);
    });

    it('treats a reference to a missing cell as any type', () => {
      const analysis = analyzeChange(BOOK, setSchema('total2', productOf('ghost', 'qty1')));
      expect(only(analysis.diagnostics, 'TYPE_MISMATCH')).toEqual([]);
    });

    it('suggests the first accepted type that every produced type converts to', () => {
      expect(suggestionFor(['text'], ['number', 'currency'])).toEqual({
        insert: 'convert',
        to: 'number',
      });
      expect(suggestionFor(['datetime'], ['currency', 'text'])).toEqual({
        insert: 'convert',
        to: 'text',
      });
      expect(suggestionFor(['boolean'], ['currency'])).toBeUndefined();
      expect(suggestionFor(['number', 'text'], ['currency'])).toEqual({
        insert: 'convert',
        to: 'currency',
        needsCurrency: true,
      });
      expect(suggestionFor(['number', 'datetime'], ['number'])).toBeUndefined();
      expect(suggestionFor(['number'], ['array', 'empty'])).toBeUndefined();
    });
  });

  describe('last good values', () => {
    it('reports computed cells a removed table deletes', () => {
      const analysis = analyzeChange(BOOK, removeTable('totals'));
      expect(only(analysis.diagnostics, 'LAST_GOOD_VALUE_LOST')).toEqual([
        {
          severity: 'warning',
          code: 'LAST_GOOD_VALUE_LOST',
          cellId: 'total1',
          reason: 'deleted',
          value: num('6'),
        },
        {
          severity: 'warning',
          code: 'LAST_GOOD_VALUE_LOST',
          cellId: 'total2',
          reason: 'deleted',
          value: num('6'),
        },
      ]);
    });

    it('reports a deleted cell that receives a sent value', () => {
      const analysis = analyzeChange(BOOK, removeRow('prices', 'r3'));
      expect(only(analysis.diagnostics, 'LAST_GOOD_VALUE_LOST')).toEqual([
        {
          severity: 'warning',
          code: 'LAST_GOOD_VALUE_LOST',
          cellId: 'qty3',
          reason: 'deleted',
          value: num('4'),
        },
      ]);
    });

    it('does not count a style target as computed', () => {
      const paint = schema([
        node('p', 'setStyle', { target: target('price1'), style: { bold: true } }),
      ]);
      const book = bookOf([{ id: 'total2', value: num('6'), schema: paint }]);
      expect(
        only(
          analyzeChange(book, removeRow('prices', 'r1', book)).diagnostics,
          'LAST_GOOD_VALUE_LOST',
        ),
      ).toEqual([]);
    });

    it('does not report plain values a change deletes', () => {
      expect(
        only(analyzeChange(BOOK, removeRow('prices', 'r1')).diagnostics, 'LAST_GOOD_VALUE_LOST'),
      ).toEqual([]);
    });

    it('reports a computed value overwritten by hand', () => {
      expect(
        only(analyzeChange(BOOK, setValue('total1', num('9'))).diagnostics, 'LAST_GOOD_VALUE_LOST'),
      ).toEqual([
        {
          severity: 'warning',
          code: 'LAST_GOOD_VALUE_LOST',
          cellId: 'total1',
          reason: 'overwritten',
          value: num('6'),
        },
      ]);
      // Setting the same value loses nothing; a receiver gets its sent value back on recompute.
      expect(
        only(analyzeChange(BOOK, setValue('total1', num('6'))).diagnostics, 'LAST_GOOD_VALUE_LOST'),
      ).toEqual([]);
      expect(
        only(analyzeChange(BOOK, setValue('qty3', num('1'))).diagnostics, 'LAST_GOOD_VALUE_LOST'),
      ).toEqual([]);
    });

    it('does not report computed cells that hold no value', () => {
      const book = bookOf([{ id: 'total1', schema: productOf('price1', 'qty1') }]);
      expect(
        only(analyzeChange(book, removeTable('totals', book)).diagnostics, 'LAST_GOOD_VALUE_LOST'),
      ).toMatchObject([{ cellId: 'total2' }]);
      expect(
        only(
          analyzeChange(book, setValue('total1', num('2'), book)).diagnostics,
          'LAST_GOOD_VALUE_LOST',
        ),
      ).toEqual([]);
    });

    it('does not report a schema change, which keeps the stored value', () => {
      expect(
        only(analyzeChange(BOOK, setSchema('total1', null)).diagnostics, 'LAST_GOOD_VALUE_LOST'),
      ).toEqual([]);
    });
  });

  it('orders errors, then warnings, then info, the same way every time', () => {
    // qty1 = item1 + total2: a text input to math, and a cycle (total1 reads qty1).
    const both = schema(
      [ref('a', 'item1'), ref('b', 'total2'), node('op', 'math', { op: 'add' })],
      [edge('a', 'value', 'op', 'left'), edge('b', 'value', 'op', 'right')],
    );
    const operation = setSchema('qty1', both);
    const first = analyzeChange(BOOK, operation);
    expect(codes(first.diagnostics)).toEqual(['WORKBOOK_CYCLE', 'TYPE_MISMATCH']);
    expect(analyzeChange(BOOK, operation)).toEqual(first);

    expect(codes(analyzeChange(BOOK, removeRow('prices', 'r3')).diagnostics)).toEqual([
      'BROKEN_REFERENCE',
      'LAST_GOOD_VALUE_LOST',
      'AFFECTED_CELLS',
    ]);
    const looped = schema(
      [ref('g', 'ghost'), node('x', 'math', { op: 'abs' }), node('y', 'math', { op: 'abs' })],
      [edge('x', 'value', 'y', 'value'), edge('y', 'value', 'x', 'value')],
    );
    expect(codes(analyzeChange(BOOK, setSchema('total1', looped)).diagnostics)).toEqual([
      'SCHEMA_CYCLE',
      'BROKEN_REFERENCE',
      'AFFECTED_CELLS',
    ]);
  });

  it('never mutates its arguments', () => {
    const snapshot = JSON.stringify(BOOK);
    // BOOK and every operation are deeply frozen: a mutation would throw.
    analyzeChange(BOOK, removeRow('prices', 'r1'));
    analyzeChange(BOOK, setSchema('price1', copyOf('total2')));
    expect(JSON.stringify(BOOK)).toBe(snapshot);
  });

  it('keeps its codes stable', () => {
    expect(DIAGNOSTIC_CODES).toEqual([
      'OPERATION_REJECTED',
      'INVALID_WORKBOOK',
      'WORKBOOK_CYCLE',
      'SCHEMA_CYCLE',
      'BROKEN_REFERENCE',
      'TYPE_MISMATCH',
      'LAST_GOOD_VALUE_LOST',
      'AFFECTED_CELLS',
    ]);
  });
});
