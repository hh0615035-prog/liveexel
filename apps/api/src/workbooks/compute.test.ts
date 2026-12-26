import {
  CELL_SCHEMA_VERSION,
  CellId,
  CellSchema,
  Operation,
  Workbook,
  maxCellsWithSchemaPerWorkbook,
  maxWorkbookBytes,
  type Cell,
  type CellValue,
} from '@livetables/contracts';
import { SEED_WORKBOOK } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import {
  VALUE_NOT_STORED,
  applyBatch,
  limitProblem,
  prepareNewWorkbook,
  recomputeAndStore,
  workbookBytes,
  type ComputeDeps,
} from './compute.js';

const deps = (): ComputeDeps => {
  let n = 0;
  return { now: () => Date.UTC(2026, 0, 1), generateId: () => `server-op-${String((n += 1))}` };
};

const AT = '2026-01-01T00:00:00Z';
const number = (value: string): CellValue => ({ type: 'number', value });

const cellOf = (workbook: Workbook, id: string): Cell | undefined =>
  workbook.tables.flatMap((t) => t.cells).find((c) => c.id === id);

const setQuantity1 = (from: string, to: string) =>
  Operation.parse({
    id: 'op-q1',
    at: AT,
    kind: 'setCellValue',
    cell: {
      tableId: 'order',
      cellId: 'order-quantity-1',
      rowId: 'order-r1',
      columnId: 'order-quantity',
    },
    presence: 'existing',
    from: number(from),
    to: number(to),
  });

/** Makes order-quantity-1 read order-total-1, which already reads order-quantity-1. */
const cycleSchema = Operation.parse({
  id: 'op-cycle',
  at: AT,
  kind: 'setCellSchema',
  cell: {
    tableId: 'order',
    cellId: 'order-quantity-1',
    rowId: 'order-r1',
    columnId: 'order-quantity',
  },
  presence: 'existing',
  from: null,
  to: {
    schemaVersion: CELL_SCHEMA_VERSION,
    nodes: [
      {
        id: 'total',
        kind: 'cellRef',
        kindVersion: 1,
        inputs: [],
        outputs: [{ key: 'value', type: 'currency' }],
        config: { ref: { kind: 'cell', id: 'order-total-1', label: 'Order / Line total / 1' } },
      },
    ],
    edges: [],
  },
});

const renameOrder = Operation.parse({
  id: 'op-rename',
  at: AT,
  kind: 'renameTable',
  tableId: 'order',
  from: 'Order',
  to: 'Orders',
});

describe('applyBatch', () => {
  it('applies the operations, recomputes dependents and stores the server values', () => {
    const result = applyBatch(SEED_WORKBOOK, [setQuantity1('2', '4')], deps());
    if (!result.ok) throw new Error(JSON.stringify(result.problem));

    const total1 = cellOf(result.workbook, 'order-total-1')?.value;
    const total4 = cellOf(result.workbook, 'order-total-4')?.value;
    expect(total1).toMatchObject({ type: 'currency', currency: 'USD' });
    expect(total1?.type === 'currency' && Number(total1.amount)).toBe(14);
    expect(total4?.type === 'currency' && Number(total4.amount)).toBeCloseTo(29.35);
    expect(cellOf(result.workbook, 'order-quantity-1')?.value).toEqual(number('4'));
    // The revision is the caller's business (the route increases it when it saves).
    expect(result.workbook.revision).toBe(SEED_WORKBOOK.revision);

    expect(result.report.values.map((v) => v.cellId)).toEqual([
      'order-quantity-1',
      'order-total-1',
      'order-total-4',
    ]);
    expect(result.report.values[1]?.value).toEqual(total1);
    expect(result.report.errors).toEqual([]);
    expect(result.report.pending).toEqual([]);
  });

  it('never mutates the workbook it gets', () => {
    const before = structuredClone(SEED_WORKBOOK);
    applyBatch(SEED_WORKBOOK, [setQuantity1('2', '4')], deps());
    expect(SEED_WORKBOOK).toEqual(before);
  });

  it('applies all operations in order or none: the failing index is reported', () => {
    const result = applyBatch(
      SEED_WORKBOOK,
      [renameOrder, setQuantity1('2', '3'), setQuantity1('2', '5')],
      deps(),
    );
    expect(result).toEqual({
      ok: false,
      problem: { kind: 'operation', index: 2, error: { code: 'Conflict', field: 'from' } },
    });
  });

  it('refuses a change made for another state (stale from)', () => {
    const result = applyBatch(SEED_WORKBOOK, [setQuantity1('9', '4')], deps());
    expect(result).toMatchObject({ ok: false, problem: { kind: 'operation', index: 0 } });
  });

  it('refuses a dependency cycle and reports its exact path', () => {
    const result = applyBatch(SEED_WORKBOOK, [cycleSchema], deps());
    if (result.ok || result.problem.kind !== 'graph') throw new Error('expected a graph problem');
    const { error } = result.problem;
    expect(error.code).toBe('CycleDetected');
    if (error.code !== 'CycleDetected') return;
    const path = error.cycle.map((label) => label.cellId);
    expect(path[0]).toBe(path[path.length - 1]);
    expect(new Set(path)).toEqual(new Set(['order-quantity-1', 'order-total-1']));
  });

  it('a change that touches no value recomputes nothing', () => {
    const result = applyBatch(SEED_WORKBOOK, [renameOrder], deps());
    if (!result.ok) throw new Error('expected success');
    expect(result.workbook.tables[1]?.name).toBe('Orders');
    expect(result.report).toEqual({ values: [], errors: [], pending: [] });
  });
});

describe('recomputeAndStore', () => {
  it('reports cell errors and keeps the last good value', () => {
    // A text quantity makes the multiplication fail: the line keeps its stored value.
    const broken = applyBatch(
      SEED_WORKBOOK,
      [
        Operation.parse({
          ...setQuantity1('2', '2'),
          to: { type: 'text', value: 'two' },
        }),
      ],
      deps(),
    );
    if (!broken.ok) throw new Error(JSON.stringify(broken.problem));
    expect(cellOf(broken.workbook, 'order-total-1')?.value).toEqual(
      cellOf(SEED_WORKBOOK, 'order-total-1')?.value,
    );
    const failed = broken.report.errors.find((e) => e.cellId === 'order-total-1');
    expect(failed?.codes.length).toBeGreaterThan(0);
    expect(failed?.codes).not.toContain(VALUE_NOT_STORED);
  });

  it('writes stored values through setCellValue operations with generated IDs', () => {
    // A stale stored value is corrected by the server.
    const stale = structuredClone(SEED_WORKBOOK);
    const total = cellOf(stale, 'order-total-1');
    if (total === undefined) throw new Error('seed changed');
    total.value = { type: 'currency', amount: '1', currency: 'USD' };
    const ids: string[] = [];
    const result = recomputeAndStore(stale, [CellId.parse('order-total-1')], {
      now: () => 0,
      generateId: () => {
        ids.push(`id${String(ids.length)}`);
        return ids[ids.length - 1] ?? '';
      },
    });
    if (!result.ok) throw new Error('expected success');
    expect(cellOf(result.workbook, 'order-total-1')?.value).toEqual(
      cellOf(SEED_WORKBOOK, 'order-total-1')?.value,
    );
    expect(ids.length).toBeGreaterThan(0);
  });
});

describe('cells that ask for a notification', () => {
  /** The seed workbook where order-total-1 asks for a notification with order-quantity-1. */
  const alerting = (): Workbook => {
    const workbook = structuredClone(SEED_WORKBOOK);
    const total = cellOf(workbook, 'order-total-1');
    if (total === undefined) throw new Error('seed changed');
    total.schema = CellSchema.parse({
      schemaVersion: CELL_SCHEMA_VERSION,
      nodes: [
        {
          id: 'quantity',
          kind: 'cellRef',
          kindVersion: 1,
          inputs: [],
          outputs: [{ key: 'value', type: 'any' }],
          config: { ref: { kind: 'cell', id: 'order-quantity-1', label: 'Quantity 1' } },
        },
        {
          id: 'tell',
          kind: 'notify',
          kindVersion: 1,
          inputs: [{ key: 'value', type: 'any' }],
          outputs: [],
          config: { channel: 'email', message: 'Quantity is {value}', recipients: ['user-1'] },
        },
      ],
      edges: [
        { from: { nodeId: 'quantity', port: 'value' }, to: { nodeId: 'tell', port: 'value' } },
      ],
    });
    return Workbook.parse(workbook);
  };
  const runOf = (result: ReturnType<typeof applyBatch>) =>
    result.ok ? result.runs.find((r) => r.cellId === 'order-total-1') : undefined;

  it('get a worker run when a change recomputes them: only the worker notifies', () => {
    expect(runOf(applyBatch(alerting(), [setQuantity1('2', '3')], deps()))).toMatchObject({
      errors: [],
      requestRun: true,
    });
  });

  it('get no run in a new or imported workbook', () => {
    expect(runOf(prepareNewWorkbook(alerting(), deps()))).toMatchObject({ requestRun: false });
  });
});

describe('prepareNewWorkbook', () => {
  it('computes every cell of a new workbook', () => {
    const stale = structuredClone(SEED_WORKBOOK);
    const total = cellOf(stale, 'order-total-4');
    if (total === undefined) throw new Error('seed changed');
    total.value = { type: 'empty' };
    const result = prepareNewWorkbook(stale, deps());
    if (!result.ok) throw new Error('expected success');
    expect(cellOf(result.workbook, 'order-total-4')?.value).toEqual(
      cellOf(SEED_WORKBOOK, 'order-total-4')?.value,
    );
  });

  it('refuses a workbook with a cycle', () => {
    const applied = structuredClone(SEED_WORKBOOK);
    const quantity = cellOf(applied, 'order-quantity-1');
    if (quantity === undefined || cycleSchema.kind !== 'setCellSchema' || cycleSchema.to === null) {
      throw new Error('seed changed');
    }
    quantity.schema = cycleSchema.to;
    expect(prepareNewWorkbook(applied, deps())).toMatchObject({
      ok: false,
      problem: { kind: 'graph', error: { code: 'CycleDetected' } },
    });
  });
});

describe('limits', () => {
  it('accepts the seed workbook', () => {
    expect(limitProblem(SEED_WORKBOOK)).toBeNull();
    expect(workbookBytes(SEED_WORKBOOK)).toBeLessThan(maxWorkbookBytes);
  });

  it('refuses more cells with a schema than maxCellsWithSchemaPerWorkbook', () => {
    const [prices] = SEED_WORKBOOK.tables;
    const schema = cellOf(SEED_WORKBOOK, 'order-total-4')?.schema;
    if (prices === undefined || schema === undefined) throw new Error('seed changed');
    const rows = Array.from({ length: maxCellsWithSchemaPerWorkbook + 1 }, (_, i) => ({
      id: `r${String(i)}`,
    }));
    const big = Workbook.parse({
      ...SEED_WORKBOOK,
      tables: [
        {
          ...prices,
          rows,
          cells: rows.map((row) => ({
            id: `c-${row.id}`,
            rowId: row.id,
            columnId: 'prices-unit',
            value: { type: 'empty' },
            schema,
          })),
        },
      ],
    });
    expect(limitProblem(big)).toEqual({
      kind: 'limit',
      limit: 'maxCellsWithSchemaPerWorkbook',
      max: maxCellsWithSchemaPerWorkbook,
    });
    expect(prepareNewWorkbook(big, deps())).toMatchObject({
      ok: false,
      problem: { kind: 'limit' },
    });
  });

  it('refuses a workbook larger than maxWorkbookBytes', () => {
    const [prices] = SEED_WORKBOOK.tables;
    if (prices === undefined) throw new Error('seed changed');
    const text = 'x'.repeat(1024 * 1024);
    const rows = Array.from({ length: 11 }, (_, i) => ({ id: `r${String(i)}` }));
    const huge = Workbook.parse({
      ...SEED_WORKBOOK,
      tables: [
        {
          ...prices,
          rows,
          cells: rows.map((row) => ({
            id: `c-${row.id}`,
            rowId: row.id,
            columnId: 'prices-item',
            value: { type: 'text', value: text },
          })),
        },
      ],
    });
    expect(limitProblem(huge)).toEqual({
      kind: 'limit',
      limit: 'maxWorkbookBytes',
      max: maxWorkbookBytes,
    });
  });
});
