// A cell schema as React Flow nodes and edges, and React Flow's connections back as schema edges.
// Pure: what each node shows (its label and summary) is passed in already in words.
import { Edge, type CellSchema, type PortType, type SchemaNode } from '@livetables/contracts';
import { nodePorts } from '@livetables/engine';
import type { Connection, Edge as FlowEdge, Node as FlowNode } from '@xyflow/react';
import { edgeIdsOf, type Point } from './graph.js';

/** A port as a node shows it: its key, and the type it declares (`any` when it declares none). */
export interface ShownPort {
  readonly key: string;
  readonly type: PortType;
}

/** The ports a node is connected by: the engine's ports, typed by what the node declares. */
export const shownPorts = (
  node: SchemaNode,
): { readonly inputs: ShownPort[]; readonly outputs: ShownPort[] } => {
  const ports = nodePorts(node);
  const typed = (keys: readonly string[], declared: SchemaNode['inputs']) =>
    keys.map((key) => ({ key, type: declared.find((port) => port.key === key)?.type ?? 'any' }));
  return { inputs: typed(ports.inputs, node.inputs), outputs: typed(ports.outputs, node.outputs) };
};

export type SchemaNodeData = {
  readonly nodeId: string;
  /** The kind, in words. */
  readonly label: string;
  /** What the node does, in short (its value, its cell, its operator). */
  readonly summary: string;
  readonly inputs: readonly ShownPort[];
  readonly outputs: readonly ShownPort[];
};

export type SchemaFlowNode = FlowNode<SchemaNodeData, 'schema'>;

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** What the flow keeps besides the schema: positions, selection and measured sizes. */
export interface FlowView {
  readonly positions: ReadonlyMap<string, Point>;
  readonly selected: ReadonlySet<string>;
  readonly measured: ReadonlyMap<string, Size>;
}

export const flowNodesOf = (
  schema: CellSchema,
  view: FlowView,
  describe: (node: SchemaNode) => { readonly label: string; readonly summary: string },
): SchemaFlowNode[] =>
  schema.nodes.map((node) => {
    const measured = view.measured.get(node.id);
    return {
      id: node.id,
      type: 'schema',
      position: view.positions.get(node.id) ?? { x: 0, y: 0 },
      selected: view.selected.has(node.id),
      data: { nodeId: node.id, ...describe(node), ...shownPorts(node) },
      ...(measured === undefined ? {} : { measured }),
    };
  });

export const flowEdgesOf = (schema: CellSchema, selected: ReadonlySet<string>): FlowEdge[] => {
  const ids = edgeIdsOf(schema);
  return schema.edges.map((edge, index) => {
    const id = ids[index] ?? String(index);
    return {
      id,
      source: edge.from.nodeId,
      sourceHandle: edge.from.port,
      target: edge.to.nodeId,
      targetHandle: edge.to.port,
      selected: selected.has(id),
    };
  });
};

/** A React Flow connection as a schema edge; undefined without both ports or valid IDs. */
export const edgeOfConnection = (connection: Connection | FlowEdge): Edge | undefined => {
  const { sourceHandle, targetHandle } = connection;
  if (sourceHandle === null || sourceHandle === undefined) return undefined;
  if (targetHandle === null || targetHandle === undefined) return undefined;
  const parsed = Edge.safeParse({
    from: { nodeId: connection.source, port: sourceHandle },
    to: { nodeId: connection.target, port: targetHandle },
  });
  return parsed.success ? parsed.data : undefined;
};
