import type { CellSchema, SchemaNode } from './cell-schema.js';
import type { NodeId, SecretRef } from './ids.js';
import type { Workbook } from './workbook.js';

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

const collectRefs = (schema: CellSchema, into: Set<SecretRef>): void => {
  for (const node of schema.nodes) {
    if (node.kind === 'httpGet' && node.config.secretRef !== undefined) {
      into.add(node.config.secretRef);
    } else if (node.kind === 'repeat' || node.kind === 'map') {
      collectRefs(node.config.body, into);
    }
  }
};

/**
 * Every secretRef a workbook holds: in cell schemas and in custom block versions, repeat and
 * map bodies included. Sorted, each once.
 */
export const secretRefsOfWorkbook = (workbook: Workbook): SecretRef[] => {
  const refs = new Set<SecretRef>();
  for (const table of workbook.tables) {
    for (const cell of table.cells) if (cell.schema !== undefined) collectRefs(cell.schema, refs);
  }
  for (const block of workbook.customBlocks ?? []) {
    for (const version of block.versions) collectRefs(version.body, refs);
  }
  return [...refs].sort();
};

/**
 * A workbook without any secretRef (stripSecretRefs on every cell schema and custom block
 * version), for workbooks that come from outside, such as an import: a reference to a secret is
 * only meaningful in the workspace that holds the secret. Never mutates its argument.
 */
export const stripWorkbookSecretRefs = (workbook: Workbook): Workbook => ({
  ...workbook,
  tables: workbook.tables.map((table) => ({
    ...table,
    cells: table.cells.map((cell) =>
      cell.schema === undefined ? cell : { ...cell, schema: stripSecretRefs(cell.schema).schema },
    ),
  })),
  ...(workbook.customBlocks === undefined
    ? {}
    : {
        customBlocks: workbook.customBlocks.map((block) => ({
          ...block,
          versions: block.versions.map((version) => ({
            ...version,
            body: stripSecretRefs(version.body).schema,
          })),
        })),
      }),
});
