import {
  CellSchema,
  CustomBlock,
  MemberId,
  NodeId,
  SchemaNode,
  UtcDateTime,
  maxMillis,
  type CellSchema as Schema,
  type CellValue,
} from '@livetables/contracts';
import type { TraceEntry } from '@livetables/engine';
import { describe, expect, it } from 'vitest';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { storedSchemaAt } from './apply.js';
import {
  MAX_EDGE_LABEL_LENGTH,
  clampStep,
  debugSchema,
  edgeValuesAt,
  nodesInTrace,
  shownNodeOf,
  stepOfNode,
} from './debug.js';
import { EMPTY_SCHEMA, edgeIdsOf, withPorts } from './graph.js';
import type { RunClock } from './run.js';

const NOW = UtcDateTime.parse('2026-03-04T05:06:07.000Z');
const CLOCK: RunClock = { now: NOW, millis: () => 0 };
const NO_LOCAL: ReadonlyMap<string, CellValue> = new Map();

const LINE: Schema = (() => {
  const schema = storedSchemaAt(sampleWorkbook, {
    tableId: 'order',
    rowId: 'order-r1',
    columnId: 'order-total',
  });
  if (schema === null) throw new Error('sample schema missing');
  return schema;
})();

const node = (value: object) =>
  withPorts(SchemaNode.parse({ kindVersion: 1, inputs: [], outputs: [], ...value }));
const schemaOf = (nodes: readonly object[], edges: readonly object[] = []): Schema =>
  CellSchema.parse({ ...EMPTY_SCHEMA, nodes: nodes.map(node), edges });
const usd = (amount: string) => ({ type: 'currency', amount, currency: 'USD' });
const amountOf = (value: CellValue | undefined): number =>
  value?.type === 'currency' ? Number(value.amount) : Number.NaN;

describe('debugging a draft', () => {
  const run = debugSchema(sampleWorkbook, LINE, NO_LOCAL, CLOCK);

  it('runs the schema once, and keeps every step of the run', () => {
    expect(amountOf(run.value)).toBe(7);
    expect(run.errors).toEqual([]);
    expect(run.trace.map((entry) => entry.nodeId)).toEqual(['price', 'quantity', 'line']);
    expect(run.trace[2]?.inputs).toEqual({
      left: usd('3.5'),
      right: { type: 'number', value: '2' },
    });
    expect(run.sampled).toEqual([]);
    expect(run.missing).toEqual([]);
    expect(run.notify).toEqual([]);
    expect(run.budgetUsed.steps).toBeGreaterThan(0);
  });

  it('reads the values the page shows now, over the stored ones', () => {
    const local = new Map<string, CellValue>([
      ['order-quantity-1', { type: 'number', value: '10' }],
    ]);
    expect(amountOf(debugSchema(sampleWorkbook, LINE, local, CLOCK).value)).toBe(35);
  });

  it('runs custom blocks from the workbook’s library, stepping inside them', () => {
    const times = node({ id: 'times', kind: 'math', config: { op: 'multiply' } });
    const block = CustomBlock.parse({
      id: 'line',
      name: 'Line total',
      versions: [
        {
          version: 1,
          inputs: [
            { key: 'price', type: 'any', targets: [{ nodeId: 'times', port: 'left' }] },
            { key: 'count', type: 'any', targets: [{ nodeId: 'times', port: 'right' }] },
          ],
          outputs: [{ key: 'value', type: 'any', source: { nodeId: 'times', port: 'value' } }],
          body: { schemaVersion: 1, nodes: [times], edges: [] },
        },
      ],
    });
    const using = CellSchema.parse({
      ...LINE,
      nodes: [
        ...LINE.nodes.filter((entry) => entry.id !== 'line'),
        SchemaNode.parse({
          id: 'uses',
          kind: 'customBlock',
          kindVersion: 1,
          inputs: [
            { key: 'price', type: 'any' },
            { key: 'count', type: 'any' },
          ],
          outputs: [{ key: 'value', type: 'any' }],
          config: { blockId: 'line' },
        }),
      ],
      edges: [
        { from: { nodeId: 'price', port: 'value' }, to: { nodeId: 'uses', port: 'price' } },
        { from: { nodeId: 'quantity', port: 'value' }, to: { nodeId: 'uses', port: 'count' } },
      ],
    });
    const book = { ...sampleWorkbook, customBlocks: [block] };
    const blockRun = debugSchema(book, using, NO_LOCAL, CLOCK);
    expect(amountOf(blockRun.value)).toBe(7);
    expect(blockRun.trace.map((entry) => entry.nodeId)).toEqual([
      'price',
      'quantity',
      'times',
      'uses',
    ]);
    expect(debugSchema(sampleWorkbook, using, NO_LOCAL, CLOCK).errors).toEqual([
      expect.objectContaining({ code: 'UnknownBlock', blockId: 'line' }),
    ]);
  });

  it('reads a cell that is not stored as empty', () => {
    const reads = schemaOf([
      { id: 'r', kind: 'cellRef', config: { ref: { kind: 'cell', id: 'nowhere', label: 'x' } } },
    ]);
    expect(debugSchema(sampleWorkbook, reads, NO_LOCAL, CLOCK).value).toEqual({ type: 'empty' });
  });

  it('gives clock blocks the time it is given', () => {
    const clock = schemaOf([{ id: 'c', kind: 'clock', config: {} }]);
    expect(debugSchema(sampleWorkbook, clock, NO_LOCAL, CLOCK).value).toEqual({
      type: 'datetime',
      value: NOW,
    });
  });

  it('answers an httpGet request with the block’s recorded sample, through the engine', () => {
    const fetch = schemaOf([
      {
        id: 'rate',
        kind: 'httpGet',
        config: {
          urlTemplate: 'https://example.com/rate',
          cacheTtlSeconds: 60,
          sample: { type: 'number', value: '1.5' },
        },
      },
    ]);
    const debug = debugSchema(sampleWorkbook, fetch, NO_LOCAL, CLOCK);
    expect(debug.value).toEqual({ type: 'number', value: '1.5' });
    expect(debug.sampled).toEqual([
      expect.objectContaining({ kind: 'httpGet', nodeId: 'rate', url: 'https://example.com/rate' }),
    ]);
    expect(debug.missing).toEqual([]);
    expect(debug.errors).toEqual([]);
  });

  it('answers requests round by round when a URL needs another block’s result', () => {
    const chain = schemaOf(
      [
        {
          id: 'first',
          kind: 'httpGet',
          config: {
            urlTemplate: 'https://example.com/code',
            cacheTtlSeconds: 60,
            sample: { type: 'text', value: 'abc' },
          },
        },
        {
          id: 'second',
          kind: 'httpGet',
          inputs: [{ key: 'q', type: 'any' }],
          config: {
            urlTemplate: 'https://example.com/find?q={q}',
            cacheTtlSeconds: 60,
            sample: { type: 'number', value: '5' },
          },
        },
      ],
      [{ from: { nodeId: 'first', port: 'value' }, to: { nodeId: 'second', port: 'q' } }],
    );
    const debug = debugSchema(sampleWorkbook, chain, NO_LOCAL, CLOCK);
    expect(debug.sampled.map((request) => request.url)).toEqual([
      'https://example.com/code',
      'https://example.com/find?q=abc',
    ]);
    expect(debug.value).toEqual({ type: 'number', value: '5' });
  });

  it('leaves a request without a sample open: the value waits for it', () => {
    const fetch = schemaOf([
      {
        id: 'rate',
        kind: 'httpGet',
        config: { urlTemplate: 'https://example.com/rate', cacheTtlSeconds: 60 },
      },
    ]);
    const debug = debugSchema(sampleWorkbook, fetch, NO_LOCAL, CLOCK);
    expect(debug.sampled).toEqual([]);
    expect(debug.missing).toEqual([
      expect.objectContaining({ nodeId: 'rate', url: 'https://example.com/rate' }),
    ]);
    expect(debug.value).toEqual({ type: 'empty' });
  });

  it('shows what a notify block would send, filled in, and sends nothing', () => {
    const member = MemberId.parse('member-1');
    const notify = schemaOf(
      [
        { id: 'total', kind: 'constant', config: { value: { type: 'number', value: '42' } } },
        {
          id: 'tell',
          kind: 'notify',
          inputs: [{ key: 'total', type: 'any' }],
          config: { channel: 'email', message: 'The total is {total}.', recipients: [member] },
        },
      ],
      [{ from: { nodeId: 'total', port: 'value' }, to: { nodeId: 'tell', port: 'total' } }],
    );
    const debug = debugSchema(sampleWorkbook, notify, NO_LOCAL, CLOCK);
    expect(debug.notify).toEqual([
      {
        kind: 'notify',
        nodeId: 'tell',
        channel: 'email',
        message: 'The total is 42.',
        recipients: [member],
      },
    ]);
    expect(debug.missing).toEqual([]);
  });

  it('reports which limit stopped a run that went over its time budget', () => {
    let now = 0;
    const slow: RunClock = {
      now: NOW,
      millis: () => {
        now += maxMillis + 1;
        return now;
      },
    };
    const debug = debugSchema(sampleWorkbook, LINE, NO_LOCAL, slow);
    expect(debug.errors).toEqual([
      expect.objectContaining({ code: 'BUDGET_EXCEEDED', limit: 'millis', max: maxMillis }),
    ]);
    expect(debug.value).toEqual({ type: 'empty' });
  });
});

// ---- stepping --------------------------------------------------------------------------------

const entry = (
  order: number,
  nodeId: string,
  outputs: Readonly<Record<string, CellValue>>,
  around?: string,
): TraceEntry => ({
  order,
  nodeId: NodeId.parse(nodeId),
  kind: 'constant',
  scope: around === undefined ? [] : [{ nodeId: NodeId.parse(around), iteration: 0 }],
  inputs: {},
  outputs,
});

describe('stepping through the trace', () => {
  const { trace } = debugSchema(sampleWorkbook, LINE, NO_LOCAL, CLOCK);
  const ids = edgeIdsOf(LINE);

  it('shows each edge’s value once its source has run', () => {
    const atFirst = edgeValuesAt(LINE, trace, 0);
    expect([...atFirst.keys()]).toEqual(['price.value>line.left']);
    expect(atFirst.get('price.value>line.left')).toEqual(usd('3.5'));
    const atLast = edgeValuesAt(LINE, trace, trace.length - 1);
    expect([...atLast.keys()]).toEqual(ids);
    expect(atLast.get('quantity.value>line.right')).toEqual({ type: 'number', value: '2' });
    expect(edgeValuesAt(LINE, [], 0).size).toBe(0);
  });

  it('jumps to the step where a block finished', () => {
    expect(nodesInTrace(trace)).toEqual(['price', 'quantity', 'line']);
    expect(stepOfNode(trace, 'line')).toBe(2);
    expect(stepOfNode(trace, 'price')).toBe(0);
    expect(stepOfNode(trace, 'nobody')).toBe(-1);
  });

  it('keeps a step inside the trace', () => {
    expect(clampStep(trace, 99)).toBe(2);
    expect(clampStep(trace, -3)).toBe(0);
    expect(clampStep(trace, 1)).toBe(1);
  });

  it('shows a step inside a repeat or map on that block, and skips it for edges', () => {
    const inBody = entry(0, 'inner', { value: { type: 'number', value: '1' } }, 'loop');
    const done = entry(1, 'loop', { value: { type: 'number', value: '9' } });
    expect(shownNodeOf(inBody)).toBe('loop');
    expect(shownNodeOf(done)).toBe('loop');
    expect(nodesInTrace([inBody, done])).toEqual(['loop']);
    expect(stepOfNode([inBody, done], 'inner')).toBe(-1);
    const schema = schemaOf(
      [
        { id: 'inner', kind: 'constant', config: { value: { type: 'number', value: '1' } } },
        { id: 'loop', kind: 'constant', config: { value: { type: 'number', value: '9' } } },
        {
          id: 'sink',
          kind: 'sendToCell',
          config: { target: { kind: 'cell', id: 'c', label: 'c' } },
        },
      ],
      [{ from: { nodeId: 'inner', port: 'value' }, to: { nodeId: 'sink', port: 'value' } }],
    );
    expect(edgeValuesAt(schema, [inBody, done], 1).size).toBe(0);
  });

  it('keeps edge labels short', () => {
    expect(MAX_EDGE_LABEL_LENGTH).toBeGreaterThan(8);
  });
});
