import { describe, expect, expectTypeOf, it } from 'vitest';
import { CELL_SCHEMA_VERSION, CellSchema, SchemaNode, type NodeKind } from './cell-schema.js';
import {
  maxNodesPerSchema,
  maxNotifyMessageLength,
  maxRepeatIterations,
  maxRoundDecimals,
  maxSwitchCases,
} from './limits.js';

const ports = { inputs: [], outputs: [{ key: 'value', type: 'any' }] };
const emptyBody = { schemaVersion: CELL_SCHEMA_VERSION, nodes: [], edges: [] };
const cellRef = { kind: 'cell', id: 'c1', label: 'A1' };

/** One valid config per node kind. */
const validConfigs: Record<NodeKind, unknown> = {
  constant: { value: { type: 'number', value: '42' } },
  cellRef: { ref: cellRef },
  logic: { op: 'if' },
  switch: { cases: [{ type: 'text', value: 'a' }] },
  math: { op: 'round', decimals: 2, rounding: 'halfEven' },
  aggregate: { op: 'count' },
  convert: { to: 'currency', currency: 'EUR' },
  ifEmpty: {},
  clock: {},
  bodyInput: { source: 'item' },
  repeat: { iterations: 10, body: emptyBody },
  map: { body: emptyBody },
  httpGet: {
    urlTemplate: 'https://api.example.com/rates?base={base}',
    secretRef: 'sec_1',
    cacheTtlSeconds: 300,
    sample: { type: 'json', value: { rate: 1.1 } },
  },
  notify: { channel: 'email', message: 'Price changed', recipients: ['m1', 'm2'] },
  setStyle: { target: cellRef, style: { backgroundColor: '#FF0000', bold: true }, priority: 2 },
  sendToCell: { target: cellRef, priority: -1 },
  customBlock: { blockId: 'blk_1' },
  comment: { text: 'Converts EUR to USD' },
};

const node = (kind: string, config: unknown, extra: Record<string, unknown> = {}) => ({
  id: `n_${kind}`,
  kind,
  kindVersion: 1,
  ...ports,
  config,
  ...extra,
});

const schemaWith = (nodes: unknown[], edges: unknown[] = []) => ({
  schemaVersion: CELL_SCHEMA_VERSION,
  nodes,
  edges,
});

describe('SchemaNode', () => {
  it.each(Object.entries(validConfigs))('accepts a valid %s node', (kind, config) => {
    expect(SchemaNode.safeParse(node(kind, config)).success).toBe(true);
  });

  it.each([
    ['math', { op: 'add' }],
    ['math', { op: 'sum' }],
    ['math', { op: 'floor' }],
    ['convert', { to: 'text' }],
    ['logic', { op: 'lte' }],
    ['setStyle', { target: cellRef, style: { italic: true } }],
    ['sendToCell', { target: cellRef }],
  ])('still accepts configs without the new optional fields: %s %j', (kind, config) => {
    expect(SchemaNode.safeParse(node(kind, config)).success).toBe(true);
  });

  it('accepts httpGet without the optional secretRef and sample', () => {
    const config = { urlTemplate: 'https://example.com', cacheTtlSeconds: 0 };
    expect(SchemaNode.safeParse(node('httpGet', config)).success).toBe(true);
  });

  it('accepts httpGet custom headers only with a secret (or one still to choose)', () => {
    const headers = [{ name: 'X-Api-Key', value: '{secret}' }];
    const base = { urlTemplate: 'https://example.com', cacheTtlSeconds: 0, headers };
    expect(SchemaNode.safeParse(node('httpGet', { ...base, secretRef: 'sec_1' })).success).toBe(
      true,
    );
    expect(SchemaNode.safeParse(node('httpGet', { ...base, needsSecret: true })).success).toBe(
      true,
    );
    expect(SchemaNode.safeParse(node('httpGet', base)).success).toBe(false);
    expect(SchemaNode.safeParse(node('httpGet', { ...base, headers: [] })).success).toBe(true);
    const host = [{ name: 'Host', value: 'internal' }];
    expect(
      SchemaNode.safeParse(node('httpGet', { ...base, secretRef: 'sec_1', headers: host })).success,
    ).toBe(false);
  });

  it.each([
    ['unknown kind', node('eval', {})],
    ['missing kindVersion', { ...node('math', { op: 'add' }), kindVersion: undefined }],
    ['kindVersion 0', node('math', { op: 'add' }, { kindVersion: 0 })],
    ['config of another kind', node('math', { value: { type: 'empty' } })],
    ['unknown math op', node('math', { op: 'sqrt' })],
    ['convert to empty', node('convert', { to: 'empty' })],
    ['convert to a bad currency code', node('convert', { to: 'currency', currency: 'usd' })],
    ['switch without cases', node('switch', { cases: [] })],
    [
      'switch above maxSwitchCases',
      node('switch', {
        cases: Array.from({ length: maxSwitchCases + 1 }, () => ({ type: 'empty' })),
      }),
    ],
    ['round with negative decimals', node('math', { op: 'round', decimals: -1 })],
    ['round above maxRoundDecimals', node('math', { op: 'round', decimals: maxRoundDecimals + 1 })],
    ['round with fractional decimals', node('math', { op: 'round', decimals: 1.5 })],
    ['unknown rounding mode', node('math', { op: 'round', rounding: 'up' })],
    ['unknown aggregate op', node('aggregate', { op: 'median' })],
    ['clock with config', node('clock', { now: '2026-01-01T00:00:00Z' })],
    ['ifEmpty with config', node('ifEmpty', { fallback: 1 })],
    ['bodyInput from an unknown source', node('bodyInput', { source: 'accumulator' })],
    ['repeat with 0 iterations', node('repeat', { iterations: 0, body: emptyBody })],
    [
      'repeat above maxRepeatIterations',
      node('repeat', { iterations: maxRepeatIterations + 1, body: emptyBody }),
    ],
    ['repeat without body', node('repeat', { iterations: 3 })],
    ['map with invalid body', node('map', { body: { nodes: [], edges: [] } })],
    [
      'httpGet over plain http',
      node('httpGet', { urlTemplate: 'http://example.com', cacheTtlSeconds: 0 }),
    ],
    [
      'httpGet negative TTL',
      node('httpGet', { urlTemplate: 'https://example.com', cacheTtlSeconds: -1 }),
    ],
    [
      'httpGet with a secret instead of a secretRef',
      node('httpGet', {
        urlTemplate: 'https://x.com',
        cacheTtlSeconds: 0,
        secretRef: 'sk live 123',
      }),
    ],
    [
      'notify message over the limit',
      node('notify', {
        channel: 'inApp',
        message: 'x'.repeat(maxNotifyMessageLength + 1),
        recipients: ['m1'],
      }),
    ],
    ['notify empty message', node('notify', { channel: 'inApp', message: '', recipients: ['m1'] })],
    [
      'notify without recipients',
      node('notify', { channel: 'inApp', message: 'hi', recipients: [] }),
    ],
    ['notify over sms', node('notify', { channel: 'sms', message: 'hi', recipients: ['m1'] })],
    [
      'setStyle with a bad color',
      node('setStyle', { target: cellRef, style: { textColor: 'red' } }),
    ],
    [
      'sendToCell to a table',
      node('sendToCell', { target: { kind: 'table', id: 't1', label: 'T' } }),
    ],
    [
      'sendToCell with a fractional priority',
      node('sendToCell', { target: cellRef, priority: 0.5 }),
    ],
    [
      'setStyle with a text priority',
      node('setStyle', { target: cellRef, style: {}, priority: 'high' }),
    ],
    ['bad port type', node('math', { op: 'add' }, { inputs: [{ key: 'a', type: 'float' }] })],
    ['bad port key', node('math', { op: 'add' }, { inputs: [{ key: '1a', type: 'number' }] })],
  ])('rejects %s', (_case, value) => {
    expect(SchemaNode.safeParse(value).success).toBe(false);
  });

  it('accepts notify messages of exactly the limit', () => {
    const config = {
      channel: 'inApp',
      message: 'x'.repeat(maxNotifyMessageLength),
      recipients: ['m1'],
    };
    expect(SchemaNode.safeParse(node('notify', config)).success).toBe(true);
  });
});

describe('CellSchema', () => {
  it('accepts nodes connected by typed ports', () => {
    const a = node('constant', validConfigs.constant, { id: 'a' });
    const b = node('convert', validConfigs.convert, {
      id: 'b',
      inputs: [{ key: 'value', type: 'number' }],
      outputs: [{ key: 'value', type: 'text' }],
    });
    const edges = [{ from: { nodeId: 'a', port: 'value' }, to: { nodeId: 'b', port: 'value' } }];
    expect(CellSchema.safeParse(schemaWith([a, b], edges)).success).toBe(true);
  });

  it('accepts bodies nested inside bodies', () => {
    const inner = schemaWith([node('map', { body: schemaWith([node('math', { op: 'sum' })]) })]);
    const outer = schemaWith([node('repeat', { iterations: 2, body: inner })]);
    expect(CellSchema.safeParse(outer).success).toBe(true);
  });

  it('rejects an invalid node deep inside a nested body', () => {
    const inner = schemaWith([node('math', { op: 'sqrt' })]);
    const outer = schemaWith([node('repeat', { iterations: 2, body: inner })]);
    expect(CellSchema.safeParse(outer).success).toBe(false);
  });

  it(`accepts ${String(maxNodesPerSchema)} nodes and rejects one more`, () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => node('comment', { text: '' }, { id: `n${String(i)}` }));
    expect(CellSchema.safeParse(schemaWith(many(maxNodesPerSchema))).success).toBe(true);
    expect(CellSchema.safeParse(schemaWith(many(maxNodesPerSchema + 1))).success).toBe(false);
  });

  it.each([
    ['wrong schemaVersion', { ...schemaWith([]), schemaVersion: 99 }],
    ['missing edges', { schemaVersion: CELL_SCHEMA_VERSION, nodes: [] }],
    [
      'edge without port',
      schemaWith([], [{ from: { nodeId: 'a' }, to: { nodeId: 'b', port: 'v' } }]),
    ],
  ])('rejects %s', (_case, value) => {
    expect(CellSchema.safeParse(value).success).toBe(false);
  });

  it('infers a precise recursive type (not any)', () => {
    type Repeat = Extract<SchemaNode, { kind: 'repeat' }>;
    expectTypeOf<Repeat['config']['body']>().toEqualTypeOf<CellSchema>();
    expectTypeOf<CellSchema['nodes'][number]>().toEqualTypeOf<SchemaNode>();
    expectTypeOf<SchemaNode>().not.toBeAny();
  });
});
