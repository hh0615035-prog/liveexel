import type { CellSchema, SchemaNode } from './cell-schema.js';
import type { NodeId } from './ids.js';

/** A schema without secretRefs, and the nodes that lost one (they now need a secret). */
export interface StrippedSchema {
  readonly schema: CellSchema;
  /** IDs of the nodes marked "needs a secret", in schema order, bodies after their node. */
  readonly needsSecret: readonly NodeId[];
}

const stripNode = (node: SchemaNode, needsSecret: NodeId[]): SchemaNode => {
  switch (node.kind) {
    case 'httpGet': {
      if (node.config.secretRef === undefined) return node;
      const config = { ...node.config, needsSecret: true as const };
      delete config.secretRef;
      needsSecret.push(node.id);
      return { ...node, config };
    }
    case 'repeat':
      return {
        ...node,
        config: { ...node.config, body: stripSchema(node.config.body, needsSecret) },
      };
    case 'map':
      return { ...node, config: { body: stripSchema(node.config.body, needsSecret) } };
    default:
      return node;
  }
};

function stripSchema(schema: CellSchema, needsSecret: NodeId[]): CellSchema {
  return { ...schema, nodes: schema.nodes.map((node) => stripNode(node, needsSecret)) };
}

/**
 * Removes every secretRef from a schema (repeat and map bodies included), for copies that leave
 * the cell: each block that had one is marked `needsSecret`, so a secret is chosen again before
 * it calls its API. IDs and everything else stay as they are. Never mutates its argument.
 */
export const stripSecretRefs = (schema: CellSchema): StrippedSchema => {
  const needsSecret: NodeId[] = [];
  return { schema: stripSchema(schema, needsSecret), needsSecret };
};
