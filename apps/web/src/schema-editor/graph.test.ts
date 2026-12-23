import {
  CellReference,
  CellSchema,
  Edge,
  SchemaNode,
  maxNodesPerSchema,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import {
  EMPTY_SCHEMA,
  LAYOUT_SPACING,
  PALETTE_KINDS,
  addNode,
  autoLayout,
  connect,
  connectProblem,
  disconnect,
  edgeIdsOf,
  newNode,
  nextNodeId,
  nodesReferencing,
  placeForNew,
  portTypeOf,
  positionsOf,
  referenceOf,
  removeElements,
  replaceNode,
  sameSchema,
  sourceOf,
  storedFormOf,
  withPorts,
  withTarget,
} from './graph.js';

const REF = CellReference.parse({
  kind: 'cell',
  id: 'prices-unit-2',
  label: 'Prices / Unit price / 2',
});

/** The stored schema of Order › Line total, row 1: price × quantity. */
const LINE: CellSchema = (() => {
  const schema = sampleWorkbook.tables
    .find((table) => table.id === 'order')
    ?.cells.find((cell) => cell.id === 'order-total-1')?.schema;
  if (schema === undefined) throw new Error('sample schema missing');
  return schema;
})();

const node = (data: Record<string, unknown>): SchemaNode =>
  SchemaNode.parse({ kindVersion: 1, inputs: [], outputs: [], ...data });

const schemaOf = (nodes: readonly SchemaNode[], edges: readonly unknown[] = []): CellSchema =>
  CellSchema.parse({ schemaVersion: 1, nodes, edges });

const edge = (from: string, fromPort: string, to: string, toPort: string) =>
  Edge.parse({
    from: { nodeId: from, port: fromPort },
    to: { nodeId: to, port: toPort },
  });

const constant = (id: string, value = '1') =>
  node({ id, kind: 'constant', config: { value: { type: 'number', value } } });
const add = (id: string) => node({ id, kind: 'math', config: { op: 'add' } });

describe('stored form and sameness', () => {
  it('stores an empty graph as no schema', () => {
    expect(storedFormOf(EMPTY_SCHEMA)).toBeNull();
    expect(storedFormOf(null)).toBeNull();
    expect(storedFormOf(LINE)).toBe(LINE);
  });

  it('compares schemas by content, an empty graph being the same as none', () => {
    expect(sameSchema(LINE, structuredClone(LINE))).toBe(true);
    expect(sameSchema(EMPTY_SCHEMA, null)).toBe(true);
    expect(sameSchema(LINE, null)).toBe(false);
    expect(sameSchema(LINE, { ...LINE, edges: [] })).toBe(false);
  });
});

describe('references', () => {
  it('reads the cell of cellRef, setStyle and sendToCell nodes only', () => {
    expect(referenceOf(node({ id: 'a', kind: 'cellRef', config: { ref: REF } }))).toEqual(REF);
    expect(
      referenceOf(node({ id: 'b', kind: 'setStyle', config: { target: REF, style: {} } })),
    ).toEqual(REF);
    expect(referenceOf(node({ id: 'c', kind: 'sendToCell', config: { target: REF } }))).toEqual(
      REF,
    );
    expect(referenceOf(constant('d'))).toBeUndefined();
  });

  it('lists the nodes that read or target a cell, in schema order', () => {
    expect(nodesReferencing(LINE, 'order-quantity-1')).toEqual(['quantity']);
    expect(nodesReferencing(LINE, 'prices-unit-1')).toEqual(['price']);
    expect(nodesReferencing(LINE, 'order-total-2')).toEqual([]);
  });
});

describe('new nodes', () => {
  it('numbers node IDs by kind, filling the first gap', () => {
    expect(nextNodeId(EMPTY_SCHEMA, 'math')).toBe('math-1');
    expect(nextNodeId(schemaOf([add('math-1'), add('math-3')]), 'math')).toBe('math-2');
    expect(nextNodeId(schemaOf([add('math-1'), add('math-2')]), 'math')).toBe('math-3');
  });

  it('declares one port type per port: a single kind, or any', () => {
    expect(portTypeOf('any')).toBe('any');
    expect(portTypeOf(['number'])).toBe('number');
    expect(portTypeOf(['number', 'currency'])).toBe('any');
    expect(portTypeOf([])).toBe('any');
  });

  it('gives every palette kind a valid default config with its ports', () => {
    for (const kind of PALETTE_KINDS) {
      const created = newNode(EMPTY_SCHEMA, kind, REF, 'currency');
      expect(created, kind).toBeDefined();
      expect(SchemaNode.safeParse(created).success, kind).toBe(true);
      expect(created?.id).toBe(`${kind}-1`);
    }
    expect(newNode(EMPTY_SCHEMA, 'math')).toMatchObject({
      inputs: [
        { key: 'left', type: 'any' },
        { key: 'right', type: 'any' },
      ],
      outputs: [{ key: 'value', type: 'any' }],
      config: { op: 'add' },
    });
    expect(newNode(EMPTY_SCHEMA, 'clock')?.outputs).toEqual([{ key: 'value', type: 'datetime' }]);
    expect(newNode(EMPTY_SCHEMA, 'constant')?.outputs).toEqual([{ key: 'value', type: 'number' }]);
    expect(newNode(EMPTY_SCHEMA, 'cellRef', REF, 'currency')?.outputs).toEqual([
      { key: 'value', type: 'currency' },
    ]);
    expect(newNode(EMPTY_SCHEMA, 'sendToCell', REF)?.inputs).toEqual([
      { key: 'value', type: 'any' },
    ]);
    expect(newNode(EMPTY_SCHEMA, 'setStyle', REF)?.config).toEqual({
      target: REF,
      style: { bold: true },
    });
  });

  it('needs a target cell for the reference kinds', () => {
    expect(newNode(EMPTY_SCHEMA, 'cellRef')).toBeUndefined();
    expect(newNode(EMPTY_SCHEMA, 'setStyle')).toBeUndefined();
    expect(newNode(EMPTY_SCHEMA, 'sendToCell')).toBeUndefined();
  });

  it('adds a node unless the schema is full', () => {
    const one = addNode(EMPTY_SCHEMA, constant('a'));
    expect(one?.nodes.map((n) => n.id)).toEqual(['a']);
    const full = schemaOf(
      Array.from({ length: maxNodesPerSchema }, (_, index) => constant(`c${String(index)}`)),
    );
    expect(addNode(full, constant('one-more'))).toBeUndefined();
    expect(addNode(schemaOf(full.nodes.slice(1)), constant('fits'))?.nodes).toHaveLength(
      maxNodesPerSchema,
    );
  });

  it('keeps the declared type of a port that stays when the config changes', () => {
    const line = LINE.nodes.find((candidate) => candidate.id === 'line');
    if (line?.kind !== 'math') throw new Error('line missing');
    const added = withPorts({ ...line, config: { op: 'add' } });
    expect(added.inputs).toEqual(line.inputs);
    const abs = withPorts({ ...line, config: { op: 'abs' } });
    expect(abs.inputs).toEqual([{ key: 'value', type: 'any' }]);
    expect(abs.outputs).toEqual(line.outputs);
  });

  it('retypes a declared port its new config no longer allows, and narrows a declared any', () => {
    const convert = (to: string, outputType: string) =>
      node({
        id: 'v',
        kind: 'convert',
        config: to === 'currency' ? { to, currency: 'USD' } : { to },
        inputs: [{ key: 'value', type: 'any' }],
        outputs: [{ key: 'value', type: outputType }],
      });
    expect(withPorts(convert('currency', 'number')).outputs).toEqual([
      { key: 'value', type: 'currency' },
    ]);
    expect(withPorts(convert('text', 'any')).outputs).toEqual([{ key: 'value', type: 'text' }]);
    expect(withPorts(convert('text', 'text')).outputs).toEqual([{ key: 'value', type: 'text' }]);
  });

  it('leaves the ports of a registry node whose config fails, and of other kinds', () => {
    const broken = node({
      id: 'x',
      kind: 'math',
      config: { op: 'add', decimals: 1 },
      inputs: [{ key: 'a', type: 'number' }],
    });
    expect(withPorts(broken)).toBe(broken);
    const comment = node({ id: 'c', kind: 'comment', config: { text: 'hi' } });
    expect(withPorts(comment)).toBe(comment);
    const ref = node({
      id: 'r',
      kind: 'cellRef',
      config: { ref: REF },
      outputs: [{ key: 'value', type: 'text' }],
    });
    expect(withPorts(ref).outputs).toEqual([{ key: 'value', type: 'text' }]);
    expect(withPorts(node({ id: 'r', kind: 'cellRef', config: { ref: REF } })).outputs).toEqual([
      { key: 'value', type: 'any' },
    ]);
  });
});

describe('edges', () => {
  it('gives edges stable IDs, numbering repeats', () => {
    expect(edgeIdsOf(LINE)).toEqual(['price.value>line.left', 'quantity.value>line.right']);
    const twice = schemaOf(
      [constant('a'), add('b')],
      [edge('a', 'value', 'b', 'left'), edge('a', 'value', 'b', 'left')],
    );
    expect(edgeIdsOf(twice)).toEqual(['a.value>b.left', 'a.value>b.left#2']);
  });

  it('refuses edges to a node itself, to ports a node lacks, and loops', () => {
    const schema = schemaOf(
      [constant('a'), add('b'), add('c')],
      [edge('a', 'value', 'b', 'left'), edge('b', 'value', 'c', 'left')],
    );
    expect(connectProblem(schema, edge('b', 'value', 'b', 'right'))).toBe('sameNode');
    expect(connectProblem(schema, edge('a', 'nope', 'b', 'right'))).toBe('unknownPort');
    expect(connectProblem(schema, edge('a', 'value', 'b', 'nope'))).toBe('unknownPort');
    expect(connectProblem(schema, edge('a', 'value', 'a', 'left'))).toBe('sameNode');
    expect(connectProblem(schema, edge('ghost', 'value', 'b', 'right'))).toBe('unknownPort');
    expect(connectProblem(schema, edge('a', 'value', 'ghost', 'left'))).toBe('unknownPort');
    expect(connectProblem(schema, edge('c', 'value', 'b', 'right'))).toBe('loop');
    expect(connectProblem(schema, edge('a', 'value', 'c', 'right'))).toBeUndefined();
  });

  it('allows an edge that only replaces the one that made a path back', () => {
    // b.left is fed by c; feeding b.left from d instead removes the only edge into b.
    const schema = schemaOf(
      [add('b'), add('c'), add('d')],
      [edge('c', 'value', 'b', 'left'), edge('b', 'value', 'd', 'left')],
    );
    expect(connectProblem(schema, edge('d', 'value', 'c', 'left'))).toBe('loop');
    const rewired = schemaOf(
      [add('b'), add('d')],
      [edge('d', 'value', 'b', 'left'), edge('b', 'value', 'd', 'left')],
    );
    expect(connectProblem(rewired, edge('d', 'value', 'b', 'left'))).toBe('loop');
    const chain = schemaOf([add('b'), add('d')], [edge('b', 'value', 'd', 'left')]);
    expect(connectProblem(chain, edge('d', 'value', 'b', 'left'))).toBe('loop');
    expect(connectProblem(chain, edge('b', 'value', 'd', 'left'))).toBeUndefined();
  });

  it('connects one edge per input, replacing the old one', () => {
    const schema = schemaOf([constant('a'), constant('z'), add('b')]);
    const once = connect(schema, edge('a', 'value', 'b', 'left'));
    expect(once.edges).toEqual([edge('a', 'value', 'b', 'left')]);
    const replaced = connect(once, edge('z', 'value', 'b', 'left'));
    expect(replaced.edges).toEqual([edge('z', 'value', 'b', 'left')]);
    const both = connect(replaced, edge('a', 'value', 'b', 'right'));
    expect(both.edges).toHaveLength(2);
    expect(sourceOf(both, edge('a', 'value', 'b', 'right').to)).toEqual({
      nodeId: 'a',
      port: 'value',
    });
  });

  it('leaves the schema as it is for a refused edge', () => {
    expect(connect(LINE, edge('line', 'value', 'line', 'left'))).toBe(LINE);
  });

  it('disconnects an input', () => {
    const input = edge('price', 'value', 'line', 'left').to;
    expect(sourceOf(LINE, input)).toEqual({ nodeId: 'price', port: 'value' });
    const cut = disconnect(LINE, input);
    expect(cut.edges).toEqual([edge('quantity', 'value', 'line', 'right')]);
    expect(sourceOf(cut, input)).toBeUndefined();
  });

  it('removes nodes with their edges, and edges by ID', () => {
    const noPrice = removeElements(LINE, ['price'], []);
    expect(noPrice.nodes.map((n) => n.id)).toEqual(['quantity', 'line']);
    expect(noPrice.edges).toEqual([edge('quantity', 'value', 'line', 'right')]);
    const noTarget = removeElements(LINE, ['line'], []);
    expect(noTarget.edges).toEqual([]);
    const noEdge = removeElements(LINE, [], ['quantity.value>line.right']);
    expect(noEdge.nodes).toHaveLength(3);
    expect(noEdge.edges).toEqual([edge('price', 'value', 'line', 'left')]);
    expect(removeElements(LINE, [], [])).toEqual(LINE);
  });
});

describe('node settings', () => {
  const lineNode = () => {
    const line = LINE.nodes.find((n) => n.id === 'line');
    if (line?.kind !== 'math') throw new Error('line missing');
    return line;
  };

  it('replaces a node and drops edges to ports that are gone', () => {
    const replaced = replaceNode(LINE, withPorts({ ...lineNode(), config: { op: 'abs' } }));
    const line = replaced.nodes.find((n) => n.id === 'line');
    expect(line?.config).toEqual({ op: 'abs' });
    expect(line?.inputs).toEqual([{ key: 'value', type: 'any' }]);
    expect(replaced.edges).toEqual([]);
    expect(replaced.nodes.map((n) => n.id)).toEqual(LINE.nodes.map((n) => n.id));
  });

  it('keeps edges whose ports stay', () => {
    const replaced = replaceNode(LINE, withPorts({ ...lineNode(), config: { op: 'add' } }));
    expect(replaced.edges).toEqual(LINE.edges);
  });

  it('replaces nodes of kinds outside the registry', () => {
    const schema = schemaOf([node({ id: 'n', kind: 'comment', config: { text: 'a' } })]);
    const comment = node({ id: 'n', kind: 'comment', config: { text: 'b' } });
    expect(replaceNode(schema, comment).nodes).toEqual([comment]);
  });

  it('points a reference node at another cell', () => {
    const moved = withTarget(LINE, 'price', REF, 'number');
    const price = moved.nodes.find((n) => n.id === 'price');
    expect(price?.kind === 'cellRef' && price.config.ref).toEqual(REF);
    expect(price?.outputs).toEqual([{ key: 'value', type: 'number' }]);
    expect(moved.edges).toEqual(LINE.edges);
    const effects = schemaOf([
      node({ id: 's', kind: 'setStyle', config: { target: REF, style: {} } }),
      node({ id: 't', kind: 'sendToCell', config: { target: REF } }),
    ]);
    const other = CellReference.parse({ ...REF, id: 'prices-unit-3', label: 'three' });
    const retargeted = withTarget(withTarget(effects, 's', other, 'any'), 't', other, 'any');
    expect(
      retargeted.nodes.map((n) => (n.kind === 'comment' ? undefined : referenceOf(n))),
    ).toEqual([other, other]);
    expect(withTarget(LINE, 'line', REF, 'any')).toBe(LINE);
    expect(withTarget(LINE, 'ghost', REF, 'any')).toBe(LINE);
  });
});

describe('layout', () => {
  it('puts nodes in columns by depth, in schema order within a column', () => {
    const layout = autoLayout(LINE);
    expect(layout.get('price')).toEqual({ x: 0, y: 0 });
    expect(layout.get('quantity')).toEqual({ x: 0, y: LAYOUT_SPACING.y });
    expect(layout.get('line')).toEqual({ x: LAYOUT_SPACING.x, y: 0 });
  });

  it('uses the longest chain for the depth', () => {
    const schema = schemaOf(
      [constant('a'), add('b'), add('c')],
      [
        edge('a', 'value', 'b', 'left'),
        edge('b', 'value', 'c', 'left'),
        edge('a', 'value', 'c', 'right'),
      ],
    );
    expect(autoLayout(schema).get('c')).toEqual({ x: 2 * LAYOUT_SPACING.x, y: 0 });
  });

  it('puts nodes in a loop after the others', () => {
    const schema = schemaOf(
      [constant('a'), add('b'), add('c')],
      [edge('b', 'value', 'c', 'left'), edge('c', 'value', 'b', 'left')],
    );
    const layout = autoLayout(schema);
    expect(layout.get('a')).toEqual({ x: 0, y: 0 });
    expect(layout.get('b')).toEqual({ x: LAYOUT_SPACING.x, y: 0 });
    expect(layout.get('c')).toEqual({ x: LAYOUT_SPACING.x, y: LAYOUT_SPACING.y });
  });

  it('ignores edges to nodes that do not exist', () => {
    const schema = schemaOf([constant('a')], [edge('a', 'value', 'ghost', 'left')]);
    expect(autoLayout(schema).get('a')).toEqual({ x: 0, y: 0 });
  });

  it('prefers the positions the user gave', () => {
    const positions = positionsOf(LINE, { line: { x: 5, y: 6 }, gone: { x: 1, y: 1 } });
    expect(positions.get('line')).toEqual({ x: 5, y: 6 });
    expect(positions.get('price')).toEqual({ x: 0, y: 0 });
    expect(positions.has('gone')).toBe(false);
  });

  it('places a new node right of the others, level with the top one', () => {
    expect(placeForNew(new Map())).toEqual({ x: 0, y: 0 });
    expect(
      placeForNew(
        new Map([
          ['a', { x: 10, y: 40 }],
          ['b', { x: 30, y: 20 }],
        ]),
      ),
    ).toEqual({ x: 30 + LAYOUT_SPACING.x, y: 20 });
  });
});
