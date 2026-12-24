import {
  CellSchema,
  PortRef,
  SchemaNode,
  UtcDateTime,
  type CellSchema as Schema,
  type CellValue,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import type { CellPosition } from '../canvas/flow.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { storedSchemaAt } from './apply.js';
import { EMPTY_SCHEMA, addNode, connect, withPorts } from './graph.js';
import { PREVIEW_MAKER, runDraft, type RunClock } from './run.js';

const LINE: CellPosition = { tableId: 'order', rowId: 'order-r1', columnId: 'order-total' };
const TOTAL: CellPosition = { tableId: 'order', rowId: 'order-r4', columnId: 'order-total' };
/** The Total row has no quantity cell: a schema there makes a new cell. */
const NEW_PLACE: CellPosition = {
  tableId: 'order',
  rowId: 'order-r4',
  columnId: 'order-quantity',
};
const NOW = UtcDateTime.parse('2026-03-04T05:06:07.000Z');
const CLOCK: RunClock = { now: NOW, millis: () => 0 };
const NO_LOCAL: ReadonlyMap<string, CellValue> = new Map();

const stored = (position: CellPosition): Schema => {
  const schema = storedSchemaAt(sampleWorkbook, position);
  if (schema === null) throw new Error('sample schema missing');
  return schema;
};

const single = (kind: string, config: object): Schema =>
  CellSchema.parse({
    ...EMPTY_SCHEMA,
    nodes: [
      withPorts(
        SchemaNode.parse({ id: 'only', kind, kindVersion: 1, inputs: [], outputs: [], config }),
      ),
    ],
  });

const usd = (amount: number) => ({ type: 'currency', currency: 'USD', amount: String(amount) });
const amountOf = (value: CellValue | undefined): number =>
  value?.type === 'currency' ? Number(value.amount) : Number.NaN;

describe('running a draft', () => {
  it('runs the stored schema as it is, with the values the page shows now', () => {
    const outcome = runDraft(sampleWorkbook, LINE, stored(LINE), NO_LOCAL, CLOCK);
    if (outcome.kind !== 'result') throw new Error(`expected a result, got ${outcome.kind}`);
    expect(amountOf(outcome.value)).toBe(7);
    expect(outcome.errors).toEqual([]);
    expect(outcome.pending).toBe(false);
    expect(outcome.others).toEqual([]);
  });

  it('uses values the page computed over the stored ones, and lists the cells that follow', () => {
    const local = new Map<string, CellValue>([
      ['order-quantity-1', { type: 'number', value: '10' }],
    ]);
    const outcome = runDraft(sampleWorkbook, LINE, stored(LINE), local, CLOCK);
    if (outcome.kind !== 'result') throw new Error(`expected a result, got ${outcome.kind}`);
    expect(amountOf(outcome.value)).toBe(35);
    expect(outcome.others.map((other) => other.cellId)).toEqual(['order-total-4']);
    expect(amountOf(outcome.others[0]?.value)).toBeCloseTo(50.35);
  });

  it('previews a changed draft without applying it', () => {
    const draft = single('constant', { value: usd(10) });
    const outcome = runDraft(sampleWorkbook, LINE, draft, NO_LOCAL, CLOCK);
    if (outcome.kind !== 'result') throw new Error(`expected a result, got ${outcome.kind}`);
    expect(amountOf(outcome.value)).toBe(10);
    expect(
      amountOf(outcome.others.find((other) => other.cellId === 'order-total-4')?.value),
    ).toBeCloseTo(25.35);
    // The workbook itself is untouched.
    expect(storedSchemaAt(sampleWorkbook, LINE)).toEqual(stored(LINE));
  });

  it('runs a draft for a place with no cell yet, as a new cell', () => {
    const outcome = runDraft(
      sampleWorkbook,
      NEW_PLACE,
      single('constant', { value: { type: 'number', value: '5' } }),
      NO_LOCAL,
      CLOCK,
    );
    expect(outcome).toEqual({
      kind: 'result',
      value: { type: 'number', value: '5' },
      errors: [],
      pending: false,
      others: [],
    });
    expect(PREVIEW_MAKER.newId()).toBe('schema-preview-cell');
  });

  it('gives clock blocks the time it is given', () => {
    const outcome = runDraft(sampleWorkbook, NEW_PLACE, single('clock', {}), NO_LOCAL, CLOCK);
    if (outcome.kind !== 'result') throw new Error(`expected a result, got ${outcome.kind}`);
    expect(outcome.value).toEqual({ type: 'datetime', value: NOW });
  });

  it('reports the run’s errors with their details', () => {
    const words = single('constant', { value: { type: 'text', value: 'many' } });
    const withConvert = addNode(
      words,
      withPorts(
        SchemaNode.parse({
          id: 'toNumber',
          kind: 'convert',
          kindVersion: 1,
          inputs: [],
          outputs: [],
          config: { to: 'number' },
        }),
      ),
    );
    if (withConvert === undefined) throw new Error('schema full');
    const draft = connect(withConvert, {
      from: PortRef.parse({ nodeId: 'only', port: 'value' }),
      to: PortRef.parse({ nodeId: 'toNumber', port: 'value' }),
    });
    expect(draft.edges).toHaveLength(1);
    const outcome = runDraft(sampleWorkbook, NEW_PLACE, draft, NO_LOCAL, CLOCK);
    if (outcome.kind !== 'result') throw new Error(`expected a result, got ${outcome.kind}`);
    expect(outcome.errors.length).toBeGreaterThan(0);
    expect(outcome.errors).toContainEqual(
      expect.objectContaining({ code: 'InvalidValue', nodeId: 'toNumber' }),
    );
  });

  it('has nothing to run for an empty draft', () => {
    expect(runDraft(sampleWorkbook, LINE, EMPTY_SCHEMA, NO_LOCAL, CLOCK)).toEqual({
      kind: 'nothing',
    });
  });

  it('says when the cell is gone', () => {
    expect(
      runDraft(sampleWorkbook, { ...LINE, rowId: 'gone' }, stored(LINE), NO_LOCAL, CLOCK),
    ).toEqual({ kind: 'gone' });
  });

  it('refuses a draft that makes cells depend on each other in a loop', () => {
    const loop = single('cellRef', {
      ref: { kind: 'cell', id: 'order-total-4', label: 'Order.Line total, row 4' },
    });
    expect(runDraft(sampleWorkbook, LINE, loop, NO_LOCAL, CLOCK)).toEqual({ kind: 'cycle' });
    expect(stored(TOTAL).nodes.length).toBeGreaterThan(0);
  });
});
