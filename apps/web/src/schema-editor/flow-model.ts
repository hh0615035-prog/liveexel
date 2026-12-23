// A cell schema as React Flow nodes and edges, and React Flow's connections back as schema edges.
// Pure: what each node shows (its label and summary) is passed in already in words.
import { Edge, type CellSchema, type SchemaNode } from '@livetables/contracts';
import { nodePorts, type PortTypes, type SchemaPortTypes } from '@livetables/engine';
import type { Connection, Edge as FlowEdge, Node as FlowNode } from '@xyflow/react';
import { edgeIdsOf, type Point } from './graph.js';

/** A port as a node shows it: its key, and the types it makes (output) or accepts (input). */
export interface ShownPort {
  readonly key: string;
  readonly types: PortTypes;
}

/** Every port is typed `any`, as for a node shown without its workbook. */
export const UNTYPED: SchemaPortTypes = { output: () => 'any', input: () => 'any' };

/** The ports a node is connected by (the engine's ports), with the engine's types. */
export const shownPorts = (
  node: SchemaNode,
  types: SchemaPortTypes = UNTYPED,
): { readonly inputs: ShownPort[]; readonly outputs: ShownPort[] } => {
  const ports = nodePorts(node);
  return {
    inputs: ports.inputs.map((key) => ({
      key,
      types: types.input({ nodeId: node.id, port: key }),
    })),
    outputs: ports.outputs.map((key) => ({
      key,
      types: types.output({ nodeId: node.id, port: key }),
    })),
  };
};

export type SchemaNodeData = {
  readonly nodeId: string;
  /** The kind, in words. */
  readonly label: string;
  /** What the node does, in short (its value, its cell, its operator); a comment's whole text. */
  readonly summary: string;
  /** Comments show as notes, with no ports. */
  readonly comment: boolean;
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
  types: SchemaPortTypes = UNTYPED,
): SchemaFlowNode[] =>
  schema.nodes.map((node) => {
    const measured = view.measured.get(node.id);
    return {
      id: node.id,
      type: 'schema',
      position: view.positions.get(node.id) ?? { x: 0, y: 0 },
      selected: view.selected.has(node.id),
      data: {
        nodeId: node.id,
        ...describe(node),
        comment: node.kind === 'comment',
        ...shownPorts(node, types),
      },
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
