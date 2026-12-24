import {
  CellId,
  Workbook,
  maxCellsWithSchemaPerWorkbook,
  type CellValue,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { defaultEvaluationLimits } from '../schema/evaluate.js';
import type { EvaluationLimits, ExternalResults } from '../schema/types.js';
import { buildWorkbookGraph } from './graph.js';
import { initialEvaluationState, recomputeWorkbook } from './recompute.js';
import type { RecomputeResult, WorkbookEvaluationState } from './types.js';

// ---- fixtures ----------------------------------------------------------------------------
// Two tables: Prices (columns Amount, Rate; rows r1..r4) and Totals (column Total; rows t1..t4).
// A cell ID names its position: amount2 is Prices / Amount / row 2, total1 is Totals / Total / 1.

const NOW = '2026-12-22T10:00:00Z';
const num = (value: string): CellValue => ({ type: 'number', value });
const bool = (value: boolean): CellValue => ({ type: 'boolean', value });
const empty: CellValue = { type: 'empty' };

interface Spec {
  readonly id: string;
  readonly column: string;
  readonly row: string;
  readonly value?: CellValue;
  readonly schema?: unknown;
}
const at = (id: string, content: { value?: CellValue; schema?: unknown } = {}): Spec => {
  const [, column = '', row = ''] = /^([a-z]+)(\d+)$/.exec(id) ?? [];
  return { id, column, row: `${column === 'total' ? 't' : 'r'}${row}`, ...content };
};
const value = (id: string, cellValue: CellValue) => at(id, { value: cellValue });
const computed = (id: string, schema: unknown, stored: CellValue = empty) =>
  at(id, { value: stored, schema });

interface Shape {
  /** Rows and columns that were deleted (their cells stay listed). */
  readonly deletedRows?: readonly string[];
  readonly deletedColumns?: readonly string[];
}
const TABLES = [
  { id: 'prices', name: 'Prices', columns: { amount: 'Amount', rate: 'Rate' }, rows: 'r' },
  { id: 'totals', name: 'Totals', columns: { total: 'Total' }, rows: 't' },
] as const;

const workbookOf = (specs: readonly Spec[], shape: Shape = {}): Workbook =>
  Workbook.parse({
    id: 'wb1',
    workspaceId: 'ws1',
    name: 'Budget',
    schemaVersion: 1,
    revision: 0,
    tables: TABLES.map((table) => ({
      id: table.id,
      name: table.name,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      columns: Object.entries(table.columns)
        .filter(([id]) => !(shape.deletedColumns ?? []).includes(id))
        .map(([id, name]) => ({ id, name, type: 'number', width: 100 })),
      rows: [1, 2, 3, 4]
        .map((n) => `${table.rows}${String(n)}`)
        .filter((id) => !(shape.deletedRows ?? []).includes(id))
        .map((id) => ({ id })),
      cells: specs
        .filter((spec) => spec.column in table.columns)
        .map((spec) => ({
          id: spec.id,
          rowId: spec.row,
          columnId: spec.column,
          value: spec.value ?? empty,
          ...(spec.schema === undefined ? {} : { schema: spec.schema }),
        })),
    })),
  });

// Schema builders.
const node = (id: string, kind: string, config: unknown, inputs: readonly string[] = []) => ({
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
const binary = (op: string, a: string, b: string) =>
  schema(
    [ref('a', a), ref('b', b), node('op', 'math', { op })],
    [edge('a', 'value', 'op', 'left'), edge('b', 'value', 'op', 'right')],
  );
const sumOf = (a: string, b: string) => binary('add', a, b);
const quotientOf = (a: string, b: string) => binary('divide', a, b);
const doubleOf = (cellId: string) =>
  schema(
    [
      ref('a', cellId),
      node('two', 'constant', { value: num('2') }),
      node('op', 'math', { op: 'multiply' }),
    ],
    [edge('a', 'value', 'op', 'left'), edge('two', 'value', 'op', 'right')],
  );
/** Sends the value of `from` to `to`. */
const sendFrom = (from: string, to: string, priority?: number, nodeId = 'send') =>
  schema(
    [
      ref('src', from),
      node(nodeId, 'sendToCell', {
        target: target(to),
        ...(priority === undefined ? {} : { priority }),
      }),
    ],
    [edge('src', 'value', nodeId, 'value')],
  );
/** Styles `to` while the boolean cell `when` is true. */
const paintWhen = (when: string, to: string, style: unknown, priority?: number, nodeId = 'paint') =>
  schema(
    [
      ref('when', when),
      node(
        nodeId,
        'setStyle',
        { target: target(to), style, ...(priority === undefined ? {} : { priority }) },
        ['when'],
      ),
    ],
    [edge('when', 'value', nodeId, 'when')],
  );

const environment = (
  external: Record<string, ExternalResults> = {},
  limits: Partial<EvaluationLimits> = {},
) => ({ external, now: NOW, limits: { ...defaultEvaluationLimits(() => 0), ...limits } });

type Done = Extract<RecomputeResult, { ok: true }>;
const done = (result: RecomputeResult): Done => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result;
};
const ids = (list: readonly string[]) => list.map((id) => CellId.parse(id));
const recompute = (
  workbook: Workbook,
  changed: readonly string[],
  state: WorkbookEvaluationState = initialEvaluationState,
  env = environment(),
): RecomputeResult => recomputeWorkbook(workbook, ids(changed), state, env);
const allCells = (workbook: Workbook) =>
  workbook.tables.flatMap((table) => table.cells.map((cell) => cell.id));
/** Full evaluation: every cell runs. */
const evaluateAll = (workbook: Workbook, state = initialEvaluationState, env = environment()) =>
  done(recomputeWorkbook(workbook, allCells(workbook), state, env));

/** What the host does with a result: store the new values in the workbook. */
const store = (workbook: Workbook, result: Done): Workbook => ({
  ...workbook,
  tables: workbook.tables.map((table) => ({
    ...table,
    cells: table.cells.map((cell) => {
      const outcome = Object.hasOwn(result.cells, cell.id) ? result.cells[cell.id] : undefined;
      return outcome === undefined ? cell : { ...cell, value: outcome.value };
    }),
  })),
});
/** Replaces cells (by ID) in a workbook. */
const edit = (workbook: Workbook, ...specs: Spec[]): Workbook => {
  const next = new Map(specs.map((spec) => [spec.id, spec]));
  const kept = workbook.tables.flatMap((table) =>
    table.cells
      .filter((cell) => !next.has(cell.id))
      .map((cell) => ({ ...at(cell.id), value: cell.value, schema: cell.schema })),
  );
  return workbookOf([...kept, ...specs]);
};
const valuesOf = (workbook: Workbook) =>
  Object.fromEntries(
    workbook.tables.flatMap((table) => table.cells.map((cell) => [cell.id, cell.value])),
  );

const label = (cellId: string) => {
  const spec = at(cellId);
  const table = TABLES.find((candidate) => spec.column in candidate.columns);
  return {
    cellId,
    tableId: table?.id,
    tableName: table?.name,
    columnId: spec.column,
    columnName: table === undefined ? '' : (table.columns as Record<string, string>)[spec.column],
    rowId: spec.row,
    rowNumber: Number(spec.row.slice(1)),
  };
};

// A chain across both tables: total1 = amount1 + rate1, total2 = 2 × total1, amount2 = total2.
const chain = [
  value('amount1', num('2')),
  value('rate1', num('3')),
  computed('total1', sumOf('amount1', 'rate1')),
  computed('total2', doubleOf('total1')),
  computed('amount2', copyOf('total2')),
  computed('rate2', schema([node('nine', 'constant', { value: num('9') })])),
];

// ---- tests --------------------------------------------------------------------------------

describe('the workbook graph', () => {
  it('spans all tables and orders cells topologically, ties by ID', () => {
    const built = buildWorkbookGraph(workbookOf(chain));
    expect(built.ok && built.graph.order).toEqual([
      'amount1',
      'rate1',
      'rate2',
      'total1',
      'total2',
      'amount2',
    ]);
  });

  it('rejects a cycle across tables with the path by table and cell names', () => {
    const workbook = workbookOf([
      computed('total1', copyOf('amount3')),
      computed('amount3', doubleOf('total1')),
    ]);
    const error = {
      code: 'CycleDetected',
      cycle: [label('amount3'), label('total1'), label('amount3')],
    };
    expect(buildWorkbookGraph(workbook)).toEqual({ ok: false, error });
    expect(error.cycle[0]).toMatchObject({
      tableName: 'Prices',
      columnName: 'Amount',
      rowNumber: 3,
    });
    // The recompute rejects it too, and runs nothing.
    expect(recompute(workbook, ['total1'])).toEqual({ ok: false, error });
  });

  it('counts sendToCell edges in cycle detection', () => {
    // amount1 reads total1 and sends to it.
    const workbook = workbookOf([
      value('total1', num('1')),
      computed('amount1', sendFrom('total1', 'total1')),
    ]);
    expect(recompute(workbook, ['total1'])).toMatchObject({
      ok: false,
      error: { cycle: [label('amount1'), label('total1'), label('amount1')] },
    });
    const self = workbookOf([
      computed('amount1', sendFrom('rate1', 'amount1')),
      value('rate1', num('1')),
    ]);
    expect(buildWorkbookGraph(self)).toMatchObject({
      ok: false,
      error: { cycle: [label('amount1'), label('amount1')] },
    });
  });

  it('counts setStyle edges in cycle detection, except a cell styling itself', () => {
    // total1 reads amount1, amount1 styles total1... and total1 styles amount1.
    const cyclic = workbookOf([
      value('rate1', bool(true)),
      computed(
        'total1',
        schema([
          ref('r', 'amount1'),
          node('paint', 'setStyle', { target: target('amount1'), style: { bold: true } }),
        ]),
      ),
      computed('amount1', copyOf('rate1')),
    ]);
    expect(buildWorkbookGraph(cyclic)).toMatchObject({
      ok: false,
      error: { cycle: [label('amount1'), label('total1'), label('amount1')] },
    });
    const selfStyled = workbookOf([
      value('rate1', bool(true)),
      computed('amount1', paintWhen('rate1', 'amount1', { italic: true })),
    ]);
    expect(done(recompute(selfStyled, ['rate1'])).styles).toEqual({
      amount1: { style: { italic: true }, warnings: [] },
    });
  });

  it('rejects a workbook where a cell ID repeats', () => {
    const workbook = workbookOf([
      value('amount1', num('1')),
      { ...value('total1', num('2')), id: 'amount1' },
    ]);
    expect(buildWorkbookGraph(workbook)).toEqual({
      ok: false,
      error: { code: 'InvalidWorkbook', reason: 'duplicateCell', cellId: 'amount1' },
    });
  });
});

describe('incremental recompute', () => {
  const evaluated = store(workbookOf(chain), evaluateAll(workbookOf(chain)));

  it('evaluates everything when every cell changed', () => {
    expect(valuesOf(evaluated)).toMatchObject({
      total1: num('5'),
      total2: num('10'),
      amount2: num('10'),
    });
  });

  it('touches only the transitive dependents, in topological order', () => {
    const result = done(recompute(edit(evaluated, value('amount1', num('4'))), ['amount1']));
    expect(result.order).toEqual(['amount1', 'total1', 'total2', 'amount2']);
    expect(result.changedCells).toEqual(['amount2', 'total1', 'total2']);
    expect(result.cells['amount2']).toEqual({
      value: num('14'),
      errors: [],
      warnings: [],
      pending: false,
    });
  });

  it('reads the stored (previous) value of every cell it does not recompute', () => {
    // rate1 now has a schema giving 100, but only amount1 changed: total1 reads rate1's stored 3.
    const workbook = edit(
      evaluated,
      value('amount1', num('4')),
      computed('rate1', copyOf('rate2'), num('3')),
    );
    expect(done(recompute(workbook, ['amount1'])).cells['total1']?.value).toEqual(num('7'));
  });

  it('gives the same values as a full evaluation', () => {
    const changed = edit(evaluated, value('rate1', num('0.5')));
    const incremental = store(changed, done(recompute(changed, ['rate1'])));
    const full = store(changed, evaluateAll(changed));
    expect(valuesOf(incremental)).toEqual(valuesOf(full));
  });

  it('reports nothing changed when values stay the same', () => {
    const result = done(recompute(evaluated, ['amount1']));
    expect(result.changedCells).toEqual([]);
    expect(result.order).toEqual(['amount1', 'total1', 'total2', 'amount2']);
  });

  it('is deterministic and leaves its arguments untouched', () => {
    const workbook = edit(evaluated, value('amount1', num('4')));
    const snapshot = structuredClone(workbook);
    const first = recompute(workbook, ['amount1']);
    expect(recompute(workbook, ['amount1'])).toEqual(first);
    expect(workbook).toEqual(snapshot);
  });

  it('works with cell IDs that are also object property names', () => {
    const workbook = workbookOf([
      { id: '__proto__', column: 'amount', row: 'r4', value: num('8') },
      computed('total4', copyOf('__proto__')),
    ]);
    const result = evaluateAll(workbook);
    expect(result.cells['total4']?.value).toEqual(num('8'));
    expect(Object.hasOwn(result.cells, '__proto__')).toBe(true);
  });
});

describe('last good value', () => {
  // total1 = amount1 / rate1, total2 = total1, total3 = 2 × total2.
  const base = workbookOf([
    value('amount1', num('6')),
    value('rate1', num('3')),
    computed('total1', quotientOf('amount1', 'rate1')),
    computed('total2', copyOf('total1')),
    computed('total3', doubleOf('total2')),
  ]);
  const first = evaluateAll(base);
  const good = store(base, first);
  const broken = edit(good, value('rate1', num('0')));
  const failed = done(recompute(broken, ['rate1'], first.state));

  it('keeps the previous value of a failing cell and carries the error', () => {
    expect(failed.cells['total1']).toEqual({
      value: num('2'),
      errors: [{ code: 'DivisionByZero', nodeId: 'op', port: 'right', scope: [] }],
      warnings: [],
      pending: false,
    });
  });

  it('runs dependents on the last good value and flags them stale, not failed', () => {
    expect(failed.cells['total2']).toEqual({
      value: num('2'),
      errors: [],
      warnings: [{ code: 'StaleInput', sources: ['total1'] }],
      pending: false,
    });
    expect(failed.cells['total3']).toMatchObject({
      value: num('4'),
      errors: [],
      warnings: [{ code: 'StaleInput', sources: ['total2'] }],
    });
    expect(failed.state.problems).toEqual({ total1: 'errored', total2: 'stale', total3: 'stale' });
    expect(failed.changedCells).toEqual([]);
  });

  it('remembers failures across recomputes', () => {
    const later = done(recompute(store(broken, failed), ['total2'], failed.state));
    expect(later.cells['total2']?.warnings).toEqual([{ code: 'StaleInput', sources: ['total1'] }]);
  });

  it('clears errors and staleness once the cell computes again', () => {
    const fixed = edit(store(broken, failed), value('rate1', num('2')));
    const result = done(recompute(fixed, ['rate1'], failed.state));
    expect(result.state.problems).toEqual({});
    expect(result.cells['total3']).toEqual({
      value: num('6'),
      errors: [],
      warnings: [],
      pending: false,
    });
  });

  it('keeps the previous value when a cell hits a limit', () => {
    const result = done(
      recompute(
        edit(good, value('amount1', num('9'))),
        ['amount1'],
        first.state,
        environment({}, { maxSteps: 2 }),
      ),
    );
    expect(result.cells['total1']).toMatchObject({
      value: num('2'),
      errors: [{ code: 'BUDGET_EXCEEDED', limit: 'steps', max: 2 }],
    });
    expect(result.state.problems['total1']).toBe('errored');
  });
});

describe('broken references', () => {
  const workbook = [
    value('amount2', num('5')),
    value('rate1', num('1')),
    computed('total1', copyOf('amount2'), num('5')),
    computed('total2', copyOf('total1'), num('5')),
  ];

  it.each([
    ['row', workbookOf(workbook, { deletedRows: ['r2'] })],
    [
      'column',
      workbookOf(
        workbook.map((spec) => (spec.id === 'amount2' ? { ...spec, column: 'rate' } : spec)),
        { deletedColumns: ['rate'] },
      ),
    ],
    ['cell', workbookOf(workbook.filter((spec) => spec.id !== 'amount2'))],
  ])('reports a reference to a deleted %s instead of reading Empty', (missing, changed) => {
    const result = done(recompute(changed, ['amount2']));
    expect(result.cells['total1']).toEqual({
      value: num('5'),
      errors: [{ code: 'BrokenReference', nodeId: 'r', ref: target('amount2'), missing }],
      warnings: [],
      pending: false,
    });
    expect(result.cells['total2']?.warnings).toEqual([{ code: 'StaleInput', sources: ['total1'] }]);
    expect(result.order).toEqual(['total1', 'total2']);
  });

  it('reports an effect aimed at a deleted cell', () => {
    const result = evaluateAll(
      workbookOf([value('rate1', num('1')), computed('total1', sendFrom('rate1', 'amount4'))]),
    );
    expect(result.cells['total1']?.errors).toEqual([
      { code: 'BrokenReference', nodeId: 'send', ref: target('amount4'), missing: 'cell' },
    ]);
  });
});

describe('sendToCell', () => {
  // total1 sends amount1 to total4; total3 reads total4.
  const sending = workbookOf([
    value('amount1', num('5')),
    computed('total1', sendFrom('amount1', 'total4')),
    value('total4', empty),
    computed('total3', doubleOf('total4')),
  ]);

  it('writes the target before its dependents run', () => {
    const result = evaluateAll(sending);
    expect(result.cells['total4']?.value).toEqual(num('5'));
    expect(result.cells['total3']?.value).toEqual(num('10'));
    expect(result.order).toEqual(['amount1', 'total1', 'total4', 'total3']);
  });

  it('leaves the last sent value in place when nothing is sent any more', () => {
    const first = evaluateAll(sending);
    const quiet = edit(store(sending, first), value('amount1', empty));
    const result = done(recompute(quiet, ['amount1'], first.state));
    expect(result.cells['total4']?.value).toEqual(num('5'));
    expect(result.state.effects).toEqual({});
  });

  it('lets the higher priority win', () => {
    const workbook = workbookOf([
      value('amount1', num('1')),
      value('amount2', num('2')),
      computed('rate1', sendFrom('amount1', 'total4', 9, 'z')),
      computed('rate2', sendFrom('amount2', 'total4', 1, 'a')),
      value('total4', empty),
    ]);
    expect(evaluateAll(workbook).cells['total4']).toMatchObject({ value: num('1'), warnings: [] });
  });

  it('breaks a tie by the lower node ID, with a warning', () => {
    const workbook = workbookOf([
      value('amount1', num('1')),
      value('amount2', num('2')),
      computed('rate1', sendFrom('amount1', 'total4', 0, 'z')),
      computed('rate2', sendFrom('amount2', 'total4', 0, 'a')),
      value('total4', empty),
    ]);
    expect(evaluateAll(workbook).cells['total4']).toMatchObject({
      value: num('2'),
      warnings: [
        {
          code: 'EffectConflict',
          property: 'value',
          winner: { cellId: 'rate2', nodeId: 'a', priority: 0 },
          losers: [{ cellId: 'rate1', nodeId: 'z', priority: 0 }],
        },
      ],
    });
  });

  it('refuses to write to a cell that has a schema', () => {
    const workbook = workbookOf([
      value('amount1', num('1')),
      computed('total1', sendFrom('amount1', 'total2')),
      computed('total2', copyOf('amount1'), num('7')),
    ]);
    const result = evaluateAll(workbook);
    expect(result.cells['total1']?.errors).toEqual([
      { code: 'InvalidEffectTarget', nodeId: 'send', target: 'total2', reason: 'targetHasSchema' },
    ]);
    expect(result.cells['total2']?.value).toEqual(num('1'));
  });

  it('a failing sender keeps its last good effect, and the target is stale', () => {
    const workbook = workbookOf([
      value('amount1', num('6')),
      value('rate1', num('3')),
      computed(
        'total1',
        schema(
          [
            ref('a', 'amount1'),
            ref('b', 'rate1'),
            node('op', 'math', { op: 'divide' }),
            node('send', 'sendToCell', { target: target('total4') }),
          ],
          [
            edge('a', 'value', 'op', 'left'),
            edge('b', 'value', 'op', 'right'),
            edge('op', 'value', 'send', 'value'),
          ],
        ),
      ),
      value('total4', empty),
    ]);
    const first = evaluateAll(workbook);
    expect(first.cells['total4']?.value).toEqual(num('2'));
    const failing = edit(store(workbook, first), value('rate1', num('0')));
    const result = done(recompute(failing, ['rate1'], first.state));
    expect(result.state.effects['total1']).toEqual(first.state.effects['total1']);
    expect(result.cells['total4']).toMatchObject({
      value: num('2'),
      warnings: [{ code: 'StaleInput', sources: ['total1'] }],
    });
  });
});

describe('setStyle and the style layer', () => {
  const painted = workbookOf([
    value('rate1', bool(true)),
    value('total1', num('42')),
    computed('amount1', paintWhen('rate1', 'total1', { bold: true, textColor: '#FF0000' })),
  ]);
  const first = evaluateAll(painted);

  it('writes styles to a separate layer and never changes the value', () => {
    expect(first.styles).toEqual({
      total1: { style: { textColor: '#FF0000', bold: true }, warnings: [] },
    });
    expect(first.cells['total1']?.value).toEqual(num('42'));
    // Only the style changed: amount1's schema has no value, total1's value stays.
    expect(first.changedCells).toEqual(['total1']);
  });

  it('removes the style when the effect stops', () => {
    const off = edit(store(painted, first), value('rate1', bool(false)));
    const result = done(recompute(off, ['rate1'], first.state));
    expect(result.styles).toEqual({ total1: { style: {}, warnings: [] } });
    expect(result.changedCells).toEqual(['total1']);
    // Restyling reruns no value: the target is not recomputed.
    expect(result.order).toEqual(['rate1', 'amount1']);
  });

  it('removes the style of a deleted source cell', () => {
    const deleted = workbookOf([value('rate1', bool(true)), value('total1', num('42'))]);
    const result = done(recompute(deleted, ['amount1'], first.state));
    expect(result.styles['total1']).toEqual({ style: {}, warnings: [] });
    expect(result.state.effects).toEqual({});
  });

  it('merges properties and resolves conflicts per property', () => {
    const workbook = (priority: number) =>
      workbookOf([
        value('rate1', bool(true)),
        value('total1', empty),
        computed('amount1', paintWhen('rate1', 'total1', { bold: true, align: 'left' })),
        computed('amount2', paintWhen('rate1', 'total1', { bold: false, italic: true }, priority)),
      ]);
    expect(evaluateAll(workbook(0)).styles['total1']).toEqual({
      style: { bold: true, italic: true, align: 'left' },
      warnings: [
        {
          code: 'EffectConflict',
          property: 'bold',
          winner: { cellId: 'amount1', nodeId: 'paint', priority: 0 },
          losers: [{ cellId: 'amount2', nodeId: 'paint', priority: 0 }],
        },
      ],
    });
    expect(evaluateAll(workbook(1)).styles['total1']).toEqual({
      style: { bold: false, italic: true, align: 'left' },
      warnings: [],
    });
  });
});

describe('external requests', () => {
  const fetching = workbookOf([
    value('amount1', { type: 'text', value: 'Oslo' }),
    computed(
      'total1',
      schema(
        [
          ref('city', 'amount1'),
          node(
            'get',
            'httpGet',
            { urlTemplate: 'https://api.example.com/w?q={city}', cacheTtlSeconds: 60 },
            ['city'],
          ),
          node(
            'tell',
            'notify',
            { channel: 'inApp', message: 'Checked {city}', recipients: ['m1'] },
            ['city'],
          ),
        ],
        [edge('city', 'value', 'get', 'city'), edge('city', 'value', 'tell', 'city')],
      ),
      num('1'),
    ),
    computed('total2', copyOf('total1')),
  ]);

  it('reports httpGet requests and keeps the previous value while they are pending', () => {
    const result = evaluateAll(fetching);
    expect(result.externalRequests).toEqual([
      {
        kind: 'httpGet',
        cellId: 'total1',
        nodeId: 'get',
        url: 'https://api.example.com/w?q=Oslo',
        cacheTtlSeconds: 60,
      },
    ]);
    expect(result.cells['total1']).toEqual({
      value: num('1'),
      errors: [],
      warnings: [],
      pending: true,
    });
    expect(result.cells['total2']).toEqual({
      value: num('1'),
      errors: [],
      warnings: [],
      pending: false,
    });
  });

  it('completes with the host results, then returns the notify request', () => {
    const result = done(
      recompute(
        fetching,
        ['total1'],
        initialEvaluationState,
        environment({ total1: { get: num('42') } }),
      ),
    );
    expect(result.cells['total1']).toMatchObject({ value: num('42'), pending: false });
    expect(result.cells['total2']?.value).toEqual(num('42'));
    expect(result.externalRequests).toEqual([
      {
        kind: 'notify',
        cellId: 'total1',
        nodeId: 'tell',
        channel: 'inApp',
        message: 'Checked Oslo',
        recipients: ['m1'],
      },
    ]);
  });
});

describe('scale', () => {
  it('recomputes a chain as long as the schema-cell limit allows', () => {
    const rows = Array.from(
      { length: maxCellsWithSchemaPerWorkbook + 1 },
      (_, index) => `row${String(index)}`,
    );
    const workbook = Workbook.parse({
      id: 'wb1',
      workspaceId: 'ws1',
      name: 'Chain',
      schemaVersion: 1,
      revision: 0,
      tables: [
        {
          id: 'chain',
          name: 'Chain',
          position: { x: 0, y: 0 },
          size: { width: 100, height: 100 },
          columns: [{ id: 'v', name: 'V', type: 'number', width: 100 }],
          rows: rows.map((id) => ({ id })),
          cells: rows.map((row, index) => ({
            id: `c${String(index)}`,
            rowId: row,
            columnId: 'v',
            value: index === 0 ? num('1') : empty,
            ...(index === 0 ? {} : { schema: copyOf(`c${String(index - 1)}`) }),
          })),
        },
      ],
    });
    const result = done(recompute(workbook, ['c0']));
    expect(result.order).toHaveLength(rows.length);
    expect(result.cells[`c${String(maxCellsWithSchemaPerWorkbook)}`]?.value).toEqual(num('1'));
  });
});

describe('a failing painter', () => {
  it('keeps its last good style', () => {
    const workbook = (rate: string) =>
      workbookOf([
        value('amount1', num('6')),
        value('rate1', num(rate)),
        value('total1', empty),
        computed(
          'amount2',
          schema(
            [
              ref('a', 'amount1'),
              ref('b', 'rate1'),
              node('op', 'math', { op: 'divide' }),
              node('paint', 'setStyle', { target: target('total1'), style: { underline: true } }, [
                'when',
              ]),
            ],
            [
              edge('a', 'value', 'op', 'left'),
              edge('b', 'value', 'op', 'right'),
              edge('op', 'value', 'paint', 'when'),
            ],
          ),
        ),
      ]);
    const first = evaluateAll(workbook('3'));
    expect(first.styles['total1']?.style).toEqual({ underline: true });
    const result = done(recompute(workbook('0'), ['rate1'], first.state));
    expect(result.cells['amount2']?.errors).toMatchObject([{ code: 'DivisionByZero' }]);
    expect(result.styles['total1']?.style).toEqual({ underline: true });
    expect(result.changedCells).toEqual([]);
  });
});

describe('effects of a changed schema', () => {
  /** amount2 underlines `to` while amount1 / rate1 succeeds; total1, total2 exist unless deleted. */
  const build = (to: string, rate: string, deleted: readonly string[] = []) =>
    workbookOf(
      [
        value('amount1', num('6')),
        value('rate1', num(rate)),
        value('total1', empty),
        value('total2', empty),
        computed(
          'amount2',
          schema(
            [
              ref('a', 'amount1'),
              ref('b', 'rate1'),
              node('op', 'math', { op: 'divide' }),
              node('paint', 'setStyle', { target: target(to), style: { underline: true } }, [
                'when',
              ]),
            ],
            [
              edge('a', 'value', 'op', 'left'),
              edge('b', 'value', 'op', 'right'),
              edge('op', 'value', 'paint', 'when'),
            ],
          ),
        ),
      ].filter((spec) => !deleted.includes(spec.id)),
    );
  const first = evaluateAll(build('total1', '3'));

  it('a failing cell keeps only the last good effects its schema still declares', () => {
    // The painter now targets total2 and fails: total1 loses its style, total2 gets none.
    const result = done(recompute(build('total2', '0'), ['amount2'], first.state));
    expect(result.state.effects).toEqual({});
    expect(result.styles).toEqual({ total1: { style: {}, warnings: [] } });
    expect(result.changedCells).toEqual(['total1']);
  });

  it('drops the style of a deleted target and reports the broken reference', () => {
    const result = done(
      recompute(build('total1', '2', ['total1']), ['total1', 'rate1'], first.state),
    );
    expect(result.cells['amount2']?.errors).toEqual([
      { code: 'BrokenReference', nodeId: 'paint', ref: target('total1'), missing: 'cell' },
    ]);
    expect(result.styles).toEqual({});
    expect(result.changedCells).toEqual([]);
    expect(result.state.effects).toEqual({});
  });
});

describe('custom blocks', () => {
  // Block `halve` (x / 2); total1 runs it on amount1.
  const halve = {
    id: 'halve',
    name: 'Halve',
    versions: [
      {
        version: 1,
        inputs: [{ key: 'x', type: 'number', targets: [{ nodeId: 'op', port: 'left' }] }],
        outputs: [{ key: 'value', type: 'number', source: { nodeId: 'op', port: 'value' } }],
        body: schema(
          [node('two', 'constant', { value: num('2') }), node('op', 'math', { op: 'divide' })],
          [edge('two', 'value', 'op', 'right')],
        ),
      },
    ],
  };
  const build = (amount: string) =>
    Workbook.parse({
      ...workbookOf([
        value('amount1', num(amount)),
        computed(
          'total1',
          schema(
            [ref('a', 'amount1'), node('half', 'customBlock', { blockId: 'halve' }, ['x'])],
            [edge('a', 'value', 'half', 'x')],
          ),
        ),
      ]),
      customBlocks: [halve],
    });

  it('runs the workbook’s blocks, and reruns a cell when what its block reads changes', () => {
    const first = evaluateAll(build('8'));
    expect(first.cells['total1']?.value).toEqual(num('4'));
    const next = done(recompute(build('10'), ['amount1'], first.state));
    expect(next.cells['total1']?.value).toEqual(num('5'));
  });
});
