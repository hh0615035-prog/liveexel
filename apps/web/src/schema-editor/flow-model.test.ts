import { SchemaNode, type CellSchema } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { storedSchemaAt } from './apply.js';
import { edgeOfConnection, flowEdgesOf, flowNodesOf, shownPorts } from './flow-model.js';

const LINE: CellSchema = (() => {
  const schema = storedSchemaAt(sampleWorkbook, {
    tableId: 'order',
    rowId: 'order-r1',
    columnId: 'order-total',
  });
  if (schema === null) throw new Error('sample schema missing');
  return schema;
})();

const describeNode = (node: SchemaNode) => ({ label: node.kind, summary: `about ${node.id}` });

describe('ports shown on a node', () => {
  it('shows the engine’s ports, typed by what the node declares', () => {
    const line = LINE.nodes.find((node) => node.id === 'line');
    if (line === undefined) throw new Error('line missing');
    expect(shownPorts(line)).toEqual({
      inputs: [
        { key: 'left', type: 'currency' },
        { key: 'right', type: 'number' },
      ],
      outputs: [{ key: 'value', type: 'currency' }],
    });
  });

  it('types ports a node does not declare as any', () => {
    const sink = SchemaNode.parse({
      id: 's',
      kind: 'sendToCell',
      kindVersion: 1,
      inputs: [],
      outputs: [],
      config: { target: { kind: 'cell', id: 'c', label: 'c' } },
    });
    expect(shownPorts(sink)).toEqual({ inputs: [{ key: 'value', type: 'any' }], outputs: [] });
  });
});

describe('flow nodes and edges', () => {
  it('makes one node per schema node with its position, selection and size', () => {
    const nodes = flowNodesOf(
      LINE,
      {
        positions: new Map([['price', { x: 1, y: 2 }]]),
        selected: new Set(['line']),
        measured: new Map([['line', { width: 100, height: 50 }]]),
      },
      describeNode,
    );
    expect(nodes.map((node) => node.id)).toEqual(['price', 'quantity', 'line']);
    expect(nodes[0]).toMatchObject({
      type: 'schema',
      position: { x: 1, y: 2 },
      selected: false,
      data: { nodeId: 'price', label: 'cellRef', summary: 'about price', inputs: [] },
    });
    expect(nodes[0]).not.toHaveProperty('measured');
    expect(nodes[1]?.position).toEqual({ x: 0, y: 0 });
    expect(nodes[2]).toMatchObject({ selected: true, measured: { width: 100, height: 50 } });
  });

  it('makes one edge per schema edge, between port handles', () => {
    const edges = flowEdgesOf(LINE, new Set(['quantity.value>line.right']));
    expect(edges).toEqual([
      {
        id: 'price.value>line.left',
        source: 'price',
        sourceHandle: 'value',
        target: 'line',
        targetHandle: 'left',
        selected: false,
      },
      {
        id: 'quantity.value>line.right',
        source: 'quantity',
        sourceHandle: 'value',
        target: 'line',
        targetHandle: 'right',
        selected: true,
      },
    ]);
  });

  it('turns a connection into a schema edge', () => {
    expect(
      edgeOfConnection({ source: 'a', sourceHandle: 'value', target: 'b', targetHandle: 'left' }),
    ).toEqual({ from: { nodeId: 'a', port: 'value' }, to: { nodeId: 'b', port: 'left' } });
  });

  it('refuses a connection without ports or with invalid IDs', () => {
    expect(
      edgeOfConnection({ source: 'a', sourceHandle: null, target: 'b', targetHandle: 'left' }),
    ).toBeUndefined();
    expect(
      edgeOfConnection({ source: 'a', sourceHandle: 'value', target: 'b', targetHandle: null }),
    ).toBeUndefined();
    expect(edgeOfConnection({ id: 'e', source: 'a', target: 'b' })).toBeUndefined();
    expect(
      edgeOfConnection({ source: 'a b', sourceHandle: 'value', target: 'b', targetHandle: 'x' }),
    ).toBeUndefined();
    expect(
      edgeOfConnection({ source: 'a', sourceHandle: '1st', target: 'b', targetHandle: 'x' }),
    ).toBeUndefined();
  });
});
