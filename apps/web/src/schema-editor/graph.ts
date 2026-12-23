// The schema editor's graph logic, pure: it reads and returns cell schemas (always valid by the
// contracts) and never evaluates anything. The editor only ever connects edges to the ports the
// engine gives a node, one edge per input, and never makes a loop of nodes.
import {
  CellSchema,
  SchemaNode,
  maxNodesPerSchema,
  type CellId,
  type CellReference,
  type Edge,
  type NodeKind,
  type Port,
  type PortType,
} from '@livetables/contracts';
import { isBlockKind, nodePorts, prepareBlock, type PortTypes } from '@livetables/engine';

export const EMPTY_SCHEMA: CellSchema = { schemaVersion: 1, nodes: [], edges: [] };

/** A schema to store: an empty graph means no schema (null). */
export const storedFormOf = (schema: CellSchema | null): CellSchema | null =>
  schema === null || schema.nodes.length === 0 ? null : schema;

/** Whether two schemas are the same once stored (an empty graph is the same as none). */
export const sameSchema = (a: CellSchema | null, b: CellSchema | null): boolean =>
  JSON.stringify(storedFormOf(a)) === JSON.stringify(storedFormOf(b));

// ---- adding nodes -----------------------------------------------------------------------------

/** The kinds the palette adds. Other kinds (bodies, external calls) show and keep their config. */
export const PALETTE_KINDS = [
  'constant',
  'cellRef',
  'math',
  'logic',
  'switch',
  'aggregate',
  'convert',
  'ifEmpty',
  'clock',
  'setStyle',
  'sendToCell',
  'comment',
] as const satisfies readonly NodeKind[];
export type PaletteKind = (typeof PALETTE_KINDS)[number];

/** Kinds that point at a cell (what they read, or the effect's target). */
export const REFERENCE_KINDS: ReadonlySet<NodeKind> = new Set([
  'cellRef',
  'setStyle',
  'sendToCell',
]);

/** The cell a node reads or targets, if it is a reference kind. */
export const referenceOf = (node: SchemaNode): CellReference | undefined => {
  switch (node.kind) {
    case 'cellRef':
      return node.config.ref;
    case 'setStyle':
    case 'sendToCell':
      return node.config.target;
    default:
      return undefined;
  }
};

/** The nodes that read or target a cell, in schema order. */
export const nodesReferencing = (schema: CellSchema, cellId: CellId | string): string[] =>
  schema.nodes.filter((node) => referenceOf(node)?.id === cellId).map((node) => node.id);

const defaultConfig = (
  kind: PaletteKind,
  target: CellReference | undefined,
): Record<string, unknown> | undefined => {
  switch (kind) {
    case 'constant':
      return { value: { type: 'number', value: '0' } };
    case 'cellRef':
      return target === undefined ? undefined : { ref: target };
    case 'math':
      return { op: 'add' };
    case 'logic':
      return { op: 'and' };
    case 'switch':
      return { cases: [{ type: 'number', value: '1' }] };
    case 'aggregate':
      return { op: 'sum' };
    case 'convert':
      return { to: 'text' };
    case 'ifEmpty':
    case 'clock':
      return {};
    case 'setStyle':
      return target === undefined ? undefined : { target, style: { bold: true } };
    case 'sendToCell':
      return target === undefined ? undefined : { target };
    case 'comment':
      return { text: '' };
  }
};

/** The first free node ID of the form `<kind>-<n>`. */
export const nextNodeId = (schema: CellSchema, kind: NodeKind): string => {
  const taken = new Set<string>(schema.nodes.map((node) => node.id));
  let number = 1;
  while (taken.has(`${kind}-${String(number)}`)) number += 1;
  return `${kind}-${String(number)}`;
};

/** One declared port type from the engine's types: a single kind, or `any`. */
export const portTypeOf = (types: PortTypes): PortType => {
  if (types === 'any' || types.length !== 1) return 'any';
  return types[0] ?? 'any';
};

const portsFrom = (
  specs: readonly { readonly key: string; readonly types: PortTypes }[],
  previous: readonly Port[],
): Port[] =>
  specs.map((spec) => ({
    key: spec.key,
    type: previous.find((port) => port.key === spec.key)?.type ?? portTypeOf(spec.types),
  }));

/**
 * A node with its declared ports matching its config: a registry block's ports (keeping the
 * declared type of a port that stays), the value of a constant, a cell reference's type. Other
 * kinds keep the ports they declare.
 */
export const withPorts = (node: SchemaNode, referenceType?: PortType): SchemaNode => {
  if (isBlockKind(node.kind)) {
    const prepared = prepareBlock(node);
    if (!prepared.ok) return node;
    return {
      ...node,
      inputs: portsFrom(prepared.block.inputs, node.inputs),
      outputs: portsFrom(prepared.block.outputs, node.outputs),
    };
  }
  switch (node.kind) {
    case 'constant':
      return { ...node, inputs: [], outputs: [{ key: 'value', type: node.config.value.type }] };
    case 'cellRef':
      return {
        ...node,
        inputs: [],
        outputs: [{ key: 'value', type: referenceType ?? node.outputs[0]?.type ?? 'any' }],
      };
    case 'sendToCell':
      return { ...node, inputs: [{ key: 'value', type: 'any' }], outputs: [] };
    default:
      return node;
  }
};

/**
 * A new node of a palette kind with its default config, or undefined when the kind needs a
 * target cell and there is none. `referenceType` is the target cell's column type.
 */
export const newNode = (
  schema: CellSchema,
  kind: PaletteKind,
  target?: CellReference,
  referenceType?: PortType,
): SchemaNode | undefined => {
  const config = defaultConfig(kind, target);
  if (config === undefined) return undefined;
  const node = SchemaNode.parse({
    id: nextNodeId(schema, kind),
    kind,
    kindVersion: 1,
    inputs: [],
    outputs: [],
    config,
  });
  return withPorts(node, referenceType);
};

/** The schema with a node added; undefined when the schema is full. */
export const addNode = (schema: CellSchema, node: SchemaNode): CellSchema | undefined =>
  schema.nodes.length >= maxNodesPerSchema
    ? undefined
    : CellSchema.parse({ ...schema, nodes: [...schema.nodes, node] });

// ---- edges ------------------------------------------------------------------------------------

const edgeKey = (edge: Edge): string =>
  `${edge.from.nodeId}.${edge.from.port}>${edge.to.nodeId}.${edge.to.port}`;

/** Stable IDs of a schema's edges, by index: the same edge listed twice gets `#2`, `#3`. */
export const edgeIdsOf = (schema: CellSchema): string[] => {
  const seen = new Map<string, number>();
  return schema.edges.map((edge) => {
    const key = edgeKey(edge);
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? key : `${key}#${String(count)}`;
  });
};

export type ConnectProblem = 'sameNode' | 'unknownPort' | 'loop';

/** Whether `start` can reach `goal` along the edges. */
const reaches = (edges: readonly Edge[], start: string, goal: string): boolean => {
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    next.set(edge.from.nodeId, [...(next.get(edge.from.nodeId) ?? []), edge.to.nodeId]);
  }
  const seen = new Set([start]);
  const queue = [start];
  for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
    if (node === goal) return true;
    for (const following of next.get(node) ?? []) {
      if (!seen.has(following)) {
        seen.add(following);
        queue.push(following);
      }
    }
  }
  return false;
};

const feeds = (edge: Edge, input: Edge['to']): boolean =>
  edge.to.nodeId === input.nodeId && edge.to.port === input.port;

/** Why an edge cannot be added, or undefined when it can (it replaces the input's edge). */
export const connectProblem = (schema: CellSchema, edge: Edge): ConnectProblem | undefined => {
  if (edge.from.nodeId === edge.to.nodeId) return 'sameNode';
  const from = schema.nodes.find((node) => node.id === edge.from.nodeId);
  const to = schema.nodes.find((node) => node.id === edge.to.nodeId);
  if (
    from === undefined ||
    to === undefined ||
    !nodePorts(from).outputs.includes(edge.from.port) ||
    !nodePorts(to).inputs.includes(edge.to.port)
  ) {
    return 'unknownPort';
  }
  // The edge it replaces ends at `to`, so it never lies on a path leaving `to`: no need to skip it.
  return reaches(schema.edges, edge.to.nodeId, edge.from.nodeId) ? 'loop' : undefined;
};

/** The schema with an edge into an input, replacing the edge that fed it; unchanged on a problem. */
export const connect = (schema: CellSchema, edge: Edge): CellSchema => {
  if (connectProblem(schema, edge) !== undefined) return schema;
  return CellSchema.parse({
    ...schema,
    edges: [...schema.edges.filter((candidate) => !feeds(candidate, edge.to)), edge],
  });
};

/** The schema without the edge that feeds an input. */
export const disconnect = (schema: CellSchema, input: Edge['to']): CellSchema => ({
  ...schema,
  edges: schema.edges.filter((edge) => !feeds(edge, input)),
});

/** The edge that feeds an input, if any. */
export const sourceOf = (schema: CellSchema, input: Edge['to']): Edge['from'] | undefined =>
  schema.edges.find((edge) => feeds(edge, input))?.from;

/** The schema without some nodes (and their edges) and some edges, by edge ID. */
export const removeElements = (
  schema: CellSchema,
  nodeIds: readonly string[],
  edgeIds: readonly string[],
): CellSchema => {
  const nodes = new Set(nodeIds);
  const edges = new Set(edgeIds);
  const ids = edgeIdsOf(schema);
  return {
    ...schema,
    nodes: schema.nodes.filter((node) => !nodes.has(node.id)),
    edges: schema.edges.filter(
      (edge, index) =>
        !nodes.has(edge.from.nodeId) && !nodes.has(edge.to.nodeId) && !edges.has(ids[index] ?? ''),
    ),
  };
};

// ---- node settings ----------------------------------------------------------------------------

export type ConfigResult =
  | { readonly ok: true; readonly schema: CellSchema }
  | { readonly ok: false; readonly problem: 'json' | 'invalid' | 'unknownNode' };

/** Edges whose ports still exist (after a node's ports changed). */
const connectedEdges = (schema: CellSchema): Edge[] => {
  const ports = new Map(schema.nodes.map((node) => [node.id, nodePorts(node)]));
  return schema.edges.filter(
    (edge) =>
      ports.get(edge.from.nodeId)?.outputs.includes(edge.from.port) === true &&
      ports.get(edge.to.nodeId)?.inputs.includes(edge.to.port) === true,
  );
};

/** The schema with a node replaced (checked by the contracts), keeping only edges that fit. */
const replaceNode = (schema: CellSchema, node: SchemaNode): CellSchema => {
  const nodes = schema.nodes.map((candidate) => (candidate.id === node.id ? node : candidate));
  const next = { ...schema, nodes };
  return CellSchema.parse({ ...next, edges: connectedEdges(next) });
};

/**
 * The schema with a node's config replaced by JSON text. The config must fit the node's kind
 * (and, for registry blocks, the block's own rules); edges to ports that are gone are dropped.
 */
export const withConfigText = (schema: CellSchema, nodeId: string, text: string): ConfigResult => {
  const node = schema.nodes.find((candidate) => candidate.id === nodeId);
  if (node === undefined) return { ok: false, problem: 'unknownNode' };
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    return { ok: false, problem: 'json' };
  }
  const parsed = SchemaNode.safeParse({ ...node, config });
  if (!parsed.success) return { ok: false, problem: 'invalid' };
  if (isBlockKind(parsed.data.kind) && !prepareBlock(parsed.data).ok) {
    return { ok: false, problem: 'invalid' };
  }
  return { ok: true, schema: replaceNode(schema, withPorts(parsed.data)) };
};

/** The schema with a reference node pointing at another cell (of column type `type`). */
export const withTarget = (
  schema: CellSchema,
  nodeId: string,
  target: CellReference,
  type: PortType,
): CellSchema => {
  const node = schema.nodes.find((candidate) => candidate.id === nodeId);
  if (node === undefined) return schema;
  switch (node.kind) {
    case 'cellRef':
      return replaceNode(
        schema,
        withPorts({ ...node, config: { ...node.config, ref: target } }, type),
      );
    case 'setStyle':
      return replaceNode(schema, { ...node, config: { ...node.config, target } });
    case 'sendToCell':
      return replaceNode(schema, { ...node, config: { ...node.config, target } });
    default:
      return schema;
  }
};

// ---- layout -----------------------------------------------------------------------------------

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Distance between layout columns (by depth) and between nodes in a column. */
export const LAYOUT_SPACING: Point = { x: 320, y: 140 };

/**
 * Positions for a schema with no stored layout: nodes in columns by their depth (the longest
 * chain of edges leading to them), in schema order within a column. Nodes in a loop go last.
 */
export const autoLayout = (schema: CellSchema): Map<string, Point> => {
  const ids: string[] = schema.nodes.map((node) => node.id);
  const known = new Set(ids);
  const incoming = new Map(ids.map((id) => [id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const edge of schema.edges) {
    if (!known.has(edge.from.nodeId) || !known.has(edge.to.nodeId)) continue;
    incoming.set(edge.to.nodeId, (incoming.get(edge.to.nodeId) ?? 0) + 1);
    outgoing.set(edge.from.nodeId, [...(outgoing.get(edge.from.nodeId) ?? []), edge.to.nodeId]);
  }
  const depth = new Map<string, number>();
  const queue = ids.filter((id) => incoming.get(id) === 0);
  for (const id of queue) depth.set(id, 0);
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const next of outgoing.get(id) ?? []) {
      depth.set(next, Math.max(depth.get(next) ?? 0, (depth.get(id) ?? 0) + 1));
      const left = (incoming.get(next) ?? 0) - 1;
      incoming.set(next, left);
      if (left === 0) queue.push(next);
    }
  }
  const deepest = Math.max(-1, ...depth.values());
  const rows = new Map<number, number>();
  const positions = new Map<string, Point>();
  for (const id of ids) {
    const column = (incoming.get(id) ?? 0) > 0 ? deepest + 1 : (depth.get(id) ?? 0);
    const row = rows.get(column) ?? 0;
    rows.set(column, row + 1);
    positions.set(id, { x: column * LAYOUT_SPACING.x, y: row * LAYOUT_SPACING.y });
  }
  return positions;
};

/** Each node's position: the one the user gave it, or the automatic one. */
export const positionsOf = (
  schema: CellSchema,
  stored: Readonly<Record<string, Point>>,
): Map<string, Point> => {
  const auto = autoLayout(schema);
  return new Map(
    schema.nodes.map((node) => [
      node.id,
      (Object.hasOwn(stored, node.id) ? stored[node.id] : undefined) ??
        auto.get(node.id) ?? { x: 0, y: 0 },
    ]),
  );
};

/** Where a new node goes: right of every node shown, level with the top one. */
export const placeForNew = (positions: ReadonlyMap<string, Point>): Point => {
  const all = [...positions.values()];
  if (all.length === 0) return { x: 0, y: 0 };
  return {
    x: Math.max(...all.map((point) => point.x)) + LAYOUT_SPACING.x,
    y: Math.min(...all.map((point) => point.y)),
  };
};
