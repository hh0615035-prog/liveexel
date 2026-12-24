import { CellId, CellSchema, CustomBlock, PortRef, Workbook } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { cellTypesOf } from './analyze.js';
import { portConflict, schemaPortTypes, type CellTypeOf } from './schema-check.js';

const node = (id: string, kind: string, config: unknown, inputs: readonly string[] = []) => ({
  id,
  kind,
  kindVersion: 1,
  inputs: inputs.map((key) => ({ key, type: 'any' })),
  outputs: [],
  config,
});
const ref = (nodeId: string, port: string) => PortRef.parse({ nodeId, port });
const cell = (id: string) => ({ kind: 'cell', id, label: id });

const SCHEMA = CellSchema.parse({
  schemaVersion: 1,
  nodes: [
    node('price', 'cellRef', { ref: cell('p1') }),
    node('name', 'cellRef', { ref: cell('n1') }),
    node('gone', 'cellRef', { ref: cell('missing') }),
    node('five', 'constant', { value: { type: 'number', value: '5' } }),
    node('sum', 'math', { op: 'add' }),
    node('toText', 'convert', { to: 'text' }),
    node('broken', 'convert', { to: 'currency' }, ['value']),
    node('note', 'comment', { text: 'hi' }),
  ],
  // A loop: port types do not depend on edges.
  edges: [
    { from: ref('sum', 'value'), to: ref('toText', 'value') },
    { from: ref('toText', 'value'), to: ref('sum', 'left') },
  ],
});

const types: CellTypeOf = (id) => {
  if (id === 'p1') return ['currency'];
  if (id === 'n1') return ['text'];
  return 'any';
};

describe('schemaPortTypes', () => {
  const ports = schemaPortTypes(SCHEMA, types);

  it('types outputs by config, constants and the cells a cellRef reads', () => {
    expect(ports.output(ref('price', 'value'))).toEqual(['currency']);
    expect(ports.output(ref('name', 'value'))).toEqual(['text']);
    expect(ports.output(ref('gone', 'value'))).toBe('any');
    expect(ports.output(ref('five', 'value'))).toEqual(['number']);
    expect(ports.output(ref('toText', 'value'))).toEqual(['text']);
  });

  it('types inputs by the registry block, even when the edges make a loop', () => {
    expect(ports.input(ref('sum', 'left'))).toEqual(['number', 'currency']);
    expect(ports.input(ref('toText', 'value'))).toEqual([
      'number',
      'text',
      'boolean',
      'datetime',
      'currency',
      'json',
    ]);
  });

  it('reads ports of a node that cannot run, unknown ports and unknown nodes as any', () => {
    expect(ports.input(ref('broken', 'value'))).toBe('any');
    expect(ports.input(ref('sum', 'nope'))).toBe('any');
    expect(ports.output(ref('nobody', 'value'))).toBe('any');
    expect(ports.output(ref('note', 'value'))).toBe('any');
  });

  it('types a custom block’s ports as its version declares them', () => {
    const version = (outputType: string) => ({
      inputs: [{ key: 'x', type: 'number', targets: [{ nodeId: 'k', port: 'value' }] }],
      outputs: [
        { key: 'value', type: outputType, source: { nodeId: 'k', port: 'value' } },
        { key: 'raw', type: 'any', source: { nodeId: 'k', port: 'value' } },
      ],
      body: { schemaVersion: 1, nodes: [node('k', 'ifEmpty', {})], edges: [] },
    });
    const block = CustomBlock.parse({
      id: 'b',
      name: 'B',
      versions: [
        { version: 1, ...version('number') },
        { version: 2, ...version('text') },
      ],
    });
    const using = CellSchema.parse({
      schemaVersion: 1,
      nodes: [
        node('one', 'customBlock', { blockId: 'b' }),
        node('two', 'customBlock', { blockId: 'b', version: 2 }),
      ],
      edges: [],
    });
    const blockPorts = schemaPortTypes(using, types, [block]);
    expect(blockPorts.input(ref('one', 'x'))).toEqual(['number']);
    expect(blockPorts.output(ref('one', 'value'))).toEqual(['number']);
    expect(blockPorts.output(ref('two', 'value'))).toEqual(['text']);
    expect(blockPorts.output(ref('two', 'raw'))).toBe('any');
    // Without the block in the library, nothing is known.
    expect(schemaPortTypes(using, types).output(ref('one', 'value'))).toBe('any');
  });
});

describe('portConflict', () => {
  it('finds no conflict when a type is shared, either side is any, or only Empty comes', () => {
    expect(portConflict(['number'], ['number', 'currency'])).toBeUndefined();
    expect(portConflict('any', ['number'])).toBeUndefined();
    expect(portConflict(['text'], 'any')).toBeUndefined();
    expect(portConflict(['empty'], ['number'])).toBeUndefined();
  });

  it('suggests the convert block that fixes a conflict', () => {
    expect(portConflict(['text'], ['number', 'currency'])).toEqual({
      produced: ['text'],
      accepted: ['number', 'currency'],
      suggestion: { insert: 'convert', to: 'number' },
    });
    expect(portConflict(['empty', 'text'], ['currency'])).toEqual({
      produced: ['text'],
      accepted: ['currency'],
      suggestion: { insert: 'convert', to: 'currency', needsCurrency: true },
    });
  });

  it('suggests nothing when no conversion fits', () => {
    expect(portConflict(['datetime'], ['number'])).toEqual({
      produced: ['datetime'],
      accepted: ['number'],
    });
  });
});

describe('cellTypesOf', () => {
  const workbook = Workbook.parse({
    schemaVersion: 1,
    id: 'wb',
    workspaceId: 'ws',
    name: 'Book',
    revision: 0,
    tables: [
      {
        id: 't',
        name: 'T',
        position: { x: 0, y: 0 },
        size: { width: 100, height: 100 },
        columns: [{ id: 'c', name: 'C', type: 'currency', width: 80 }],
        rows: [{ id: 'r', height: 24 }],
        cells: [
          { id: 'here', rowId: 'r', columnId: 'c', value: { type: 'empty' } },
          { id: 'orphan', rowId: 'gone', columnId: 'c', value: { type: 'empty' } },
        ],
      },
    ],
  });
  const typeOf = cellTypesOf(workbook);

  it('reads the column type of a cell, and any for a cell that is gone', () => {
    expect(typeOf(CellId.parse('here'))).toEqual(['currency']);
    expect(typeOf(CellId.parse('orphan'))).toBe('any');
    expect(typeOf(CellId.parse('nowhere'))).toBe('any');
  });
});
