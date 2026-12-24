// Custom blocks in the editor, pure: saving selected nodes as a block (a new block, or a new
// version of one), adding a block from the library, moving a node to a block's latest version,
// and unpacking a node back into the nodes of its block so they can be edited and saved again.
// Saved versions never change: editing a block saves a new version, and every node keeps the
// version it uses until the user upgrades it.
import {
  CellSchema,
  CustomBlock,
  CustomBlockVersion,
  Operation,
  SchemaNode,
  maxCustomBlockPorts,
  NodeId,
  maxNodesPerSchema,
  versionOfNode,
  type CustomBlockId,
  type Edge,
  type NodeKind,
  type PortRef,
  type PortType,
  type Workbook,
} from '@livetables/contracts';
import {
  customBlockProblem,
  schemaOutline,
  type CustomBlockProblem,
  type SchemaPortTypes,
} from '@livetables/engine';
import type { Translate } from '../i18n/translate.js';
import type { OperationMaker } from '../table/commands.js';
import { describeBlockProblem } from '../table/describe.js';
import { KIND_LABELS } from './describe.js';
import { nextNodeId, portTypeOf, replaceNode } from './graph.js';

/** Kinds a block may not hold: a block reads no cells, makes no effects and calls nothing. */
export const KINDS_OUTSIDE_BLOCKS: ReadonlySet<NodeKind> = new Set([
  'cellRef',
  'setStyle',
  'sendToCell',
  'httpGet',
  'notify',
  'bodyInput',
]);

/** The newest version number of a block (versions are numbered 1 to n). */
export const latestVersion = (block: CustomBlock): number => block.versions.length;

/** One version of a block, if it has it. */
export const versionOf = (block: CustomBlock, version: number): CustomBlockVersion | undefined =>
  block.versions.find((entry) => entry.version === version);

/** A customBlock node's block and version, if the library has them. */
export const blockOfNode = (
  node: SchemaNode,
  blocks: readonly CustomBlock[],
):
  { readonly block: CustomBlock; readonly version: CustomBlockVersion | undefined } | undefined => {
  if (node.kind !== 'customBlock') return undefined;
  const block = blocks.find((candidate) => candidate.id === node.config.blockId);
  return block === undefined
    ? undefined
    : { block, version: versionOf(block, versionOfNode(node.config)) };
};

const portKeyOf = (ref: PortRef): string => `${ref.nodeId}.${ref.port}`;

/** A customBlock node using one version, with the ports that version declares. */
const nodeFor = (id: string, blockId: CustomBlockId, version: CustomBlockVersion): SchemaNode =>
  SchemaNode.parse({
    id,
    kind: 'customBlock',
    kindVersion: 1,
    inputs: version.inputs.map((input) => ({ key: input.key, type: input.type })),
    outputs: version.outputs.map((output) => ({ key: output.key, type: output.type })),
    config: { blockId, version: version.version },
  });

/** A new node for a library block's latest version. */
export const blockNode = (schema: CellSchema, block: CustomBlock): SchemaNode | undefined => {
  const version = versionOf(block, latestVersion(block));
  return version === undefined
    ? undefined
    : nodeFor(nextNodeId(schema, 'customBlock'), block.id, version);
};

// ---- saving a selection as a block --------------------------------------------------------

/** Why the selected nodes cannot be saved as a block. */
export type ExtractProblem =
  | { readonly code: 'empty' }
  /** A node of a kind blocks may not hold. */
  | { readonly code: 'notAllowed'; readonly nodeId: string; readonly kind: NodeKind }
  /** Nothing leaves the selection and it does not hold the cell's value. */
  | { readonly code: 'noOutput' }
  | { readonly code: 'tooManyPorts'; readonly max: number }
  /** A path leaves the selection and comes back into it: one node would depend on itself. */
  | { readonly code: 'loop' }
  /** The block node would change which node gives the cell its value. */
  | { readonly code: 'changesValue' }
  | { readonly code: 'invalid'; readonly problem: CustomBlockProblem };

/** Where a selection is saved: a new block, or a new version of a library block. */
export type SaveTarget =
  | { readonly kind: 'new'; readonly blockId: CustomBlockId; readonly name: string }
  | { readonly kind: 'version'; readonly blockId: CustomBlockId };

export type Extraction =
  | {
      readonly ok: true;
      /** The block as it is now (null: a new block) and as it will be saved. */
      readonly from: CustomBlock | null;
      readonly to: CustomBlock;
      /** The schema with the selection replaced by one node using the new version. */
      readonly schema: CellSchema;
      readonly nodeId: string;
    }
  | { readonly ok: false; readonly problem: ExtractProblem };

/** A port's single type, or any. */
const single = (types: ReturnType<SchemaPortTypes['output']>): PortType => portTypeOf(types);

/** An input's type: what its source makes, when every port it feeds accepts that. */
const inputType = (
  types: SchemaPortTypes,
  from: PortRef,
  targets: readonly PortRef[],
): PortType => {
  const made = single(types.output(from));
  if (made === 'any') return 'any';
  const fits = targets.every((target) => {
    const accepted = types.input(target);
    return accepted === 'any' || (accepted as readonly string[]).includes(made);
  });
  return fits ? made : 'any';
};

/** Edges grouped by their source port, in edge order. */
const bySource = (edges: readonly Edge[]): Map<string, { from: PortRef; edges: Edge[] }> => {
  const groups = new Map<string, { from: PortRef; edges: Edge[] }>();
  for (const edge of edges) {
    const key = portKeyOf(edge.from);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { from: edge.from, edges: [edge] });
    else group.edges.push(edge);
  }
  return groups;
};

/**
 * Saves the selected nodes as a block version: one input per output outside the selection that
 * feeds it, one output per selected output that feeds a node outside it, and the output `value`
 * when the selection holds the node giving the cell its value. Ports are typed by what flows
 * through them. Node IDs stay as they are inside the block; the schema gets one new node.
 */
export const extractBlock = (
  schema: CellSchema,
  selected: ReadonlySet<string>,
  blocks: readonly CustomBlock[],
  types: SchemaPortTypes,
  target: SaveTarget,
): Extraction => {
  const fail = (problem: ExtractProblem): Extraction => ({ ok: false, problem });
  const inside = schema.nodes.filter((node) => selected.has(node.id));
  if (inside.length === 0) return fail({ code: 'empty' });
  const forbidden = inside.find((node) => KINDS_OUTSIDE_BLOCKS.has(node.kind));
  if (forbidden !== undefined) {
    return fail({ code: 'notAllowed', nodeId: forbidden.id, kind: forbidden.kind });
  }
  const isIn = (ref: PortRef) => selected.has(ref.nodeId);
  const entering = bySource(schema.edges.filter((edge) => !isIn(edge.from) && isIn(edge.to)));
  const leaving = bySource(schema.edges.filter((edge) => isIn(edge.from) && !isIn(edge.to)));

  const inputs = [...entering.values()].map((group, index) => ({
    key: `in${String(index + 1)}`,
    type: inputType(
      types,
      group.from,
      group.edges.map((edge) => edge.to),
    ),
    targets: group.edges.map((edge) => edge.to),
    from: group.from,
  }));
  const before = schemaOutline(schema, blocks);
  const holdsValue = before.valueNode !== undefined && selected.has(before.valueNode);
  const outputs: { key: string; type: PortType; source: PortRef }[] = [];
  if (holdsValue && before.valueNode !== undefined) {
    const source = { nodeId: before.valueNode, port: 'value' };
    outputs.push({ key: 'value', type: single(types.output(source)), source });
  }
  for (const group of leaving.values()) {
    outputs.push({
      key: `out${String(outputs.length + 1)}`,
      type: single(types.output(group.from)),
      source: group.from,
    });
  }
  if (outputs.length === 0) return fail({ code: 'noOutput' });
  if (inputs.length > maxCustomBlockPorts || outputs.length > maxCustomBlockPorts) {
    return fail({ code: 'tooManyPorts', max: maxCustomBlockPorts });
  }

  const from = blocks.find((block) => block.id === target.blockId) ?? null;
  const version = CustomBlockVersion.parse({
    version: (from?.versions.length ?? 0) + 1,
    inputs: inputs.map(({ key, type, targets }) => ({ key, type, targets })),
    outputs,
    body: {
      schemaVersion: schema.schemaVersion,
      nodes: inside,
      edges: schema.edges.filter((edge) => isIn(edge.from) && isIn(edge.to)),
    },
  });
  const to = CustomBlock.parse({
    id: target.blockId,
    name: from?.name ?? (target.kind === 'new' ? target.name : target.blockId),
    versions: [...(from?.versions ?? []), version],
  });
  const problem = customBlockProblem(blocks, from, to);
  if (problem !== undefined) return fail({ code: 'invalid', problem });

  // The schema: the block node where the first selected node was, wired like the selection.
  const nodeId = nextNodeId(schema, 'customBlock');
  const node = nodeFor(nodeId, to.id, version);
  const firstAt = schema.nodes.findIndex((candidate) => selected.has(candidate.id));
  const nodes = schema.nodes.filter((candidate) => !selected.has(candidate.id));
  nodes.splice(firstAt, 0, node);
  const inputKey = new Map(inputs.map((input) => [portKeyOf(input.from), input.key]));
  const outputKey = new Map(outputs.map((output) => [portKeyOf(output.source), output.key]));
  const fed = new Set<string>();
  const edges = schema.edges.flatMap((edge): Edge[] => {
    if (!isIn(edge.from) && !isIn(edge.to)) return [edge];
    if (isIn(edge.from) && isIn(edge.to)) return [];
    if (isIn(edge.to)) {
      const key = inputKey.get(portKeyOf(edge.from)) ?? '';
      if (fed.has(key)) return [];
      fed.add(key);
      return [{ from: edge.from, to: { nodeId: node.id, port: key } }];
    }
    return [
      { from: { nodeId: node.id, port: outputKey.get(portKeyOf(edge.from)) ?? '' }, to: edge.to },
    ];
  });
  const next = CellSchema.parse({ ...schema, nodes, edges });

  const library = [...blocks.filter((block) => block.id !== to.id), to];
  const after = schemaOutline(next, library);
  if (after.loop) return fail({ code: 'loop' });
  if (after.valueNode !== (holdsValue ? nodeId : before.valueNode)) {
    return fail({ code: 'changesValue' });
  }
  return { ok: true, from, to, schema: next, nodeId };
};

/** Why the selection cannot be saved as a block, in words. */
export const describeExtractProblem = (
  problem: ExtractProblem,
  workbook: Workbook,
  t: Translate,
): string => {
  switch (problem.code) {
    case 'empty':
      return t('schema.saveBlock.empty');
    case 'notAllowed':
      return t('schema.saveBlock.notAllowed', {
        node: problem.nodeId,
        kind: t(KIND_LABELS[problem.kind]),
      });
    case 'noOutput':
      return t('schema.saveBlock.noOutput');
    case 'tooManyPorts':
      return t('schema.saveBlock.tooManyPorts', { max: problem.max });
    case 'loop':
      return t('schema.saveBlock.loop');
    case 'changesValue':
      return t('schema.saveBlock.changesValue');
    case 'invalid':
      return describeBlockProblem(problem.problem, workbook, t);
  }
};

/** The operation that saves a block (as extractBlock returned it). */
export const saveBlockOperation = (
  maker: OperationMaker,
  from: CustomBlock | null,
  to: CustomBlock,
): Operation =>
  Operation.parse({ ...maker.identity(), kind: 'setCustomBlock', blockId: to.id, from, to });

// ---- upgrading and unpacking --------------------------------------------------------------

/**
 * The schema with a customBlock node moved to its block's latest version: its ports become that
 * version's, and edges to ports it no longer has are dropped (`dropped` counts them).
 */
export const upgradeNode = (
  schema: CellSchema,
  nodeId: string,
  blocks: readonly CustomBlock[],
): { readonly schema: CellSchema; readonly dropped: number } | undefined => {
  const node = schema.nodes.find((candidate) => candidate.id === nodeId);
  const found = node === undefined ? undefined : blockOfNode(node, blocks);
  if (found === undefined) return undefined;
  const latest = versionOf(found.block, latestVersion(found.block));
  if (latest === undefined) return undefined;
  const next = replaceNode(schema, nodeFor(nodeId, found.block.id, latest));
  return { schema: next, dropped: schema.edges.length - next.edges.length };
};

/** A free node ID based on `id`: itself, else `id-2`, `id-3`… */
const freeId = (id: string, taken: Set<string>): string => {
  let candidate = id;
  for (let number = 2; taken.has(candidate); number += 1) candidate = `${id}-${String(number)}`;
  taken.add(candidate);
  return candidate;
};

export type Unpacked =
  | {
      readonly ok: true;
      readonly schema: CellSchema;
      /** The IDs the block's nodes have in the schema, in body order. */
      readonly nodeIds: readonly string[];
    }
  | { readonly ok: false; readonly reason: 'unknown' | 'full' };

/**
 * The schema with a customBlock node replaced by the nodes of the version it uses, wired as the
 * node was: what fed an input feeds the ports that input fed, and what an output fed is fed by
 * that output's source. Body nodes keep their IDs unless the schema already has them.
 */
export const unpackNode = (
  schema: CellSchema,
  nodeId: string,
  blocks: readonly CustomBlock[],
): Unpacked => {
  const node = schema.nodes.find((candidate) => candidate.id === nodeId);
  const version = node === undefined ? undefined : blockOfNode(node, blocks)?.version;
  if (version === undefined) return { ok: false, reason: 'unknown' };
  const rest = schema.nodes.filter((candidate) => candidate.id !== nodeId);
  if (rest.length + version.body.nodes.length > maxNodesPerSchema) {
    return { ok: false, reason: 'full' };
  }
  const taken = new Set<string>(rest.map((candidate) => candidate.id));
  const ids = new Map(
    version.body.nodes.map((inner) => [inner.id, NodeId.parse(freeId(inner.id, taken))]),
  );
  const renamed = (ref: PortRef): PortRef => ({
    nodeId: ids.get(ref.nodeId) ?? ref.nodeId,
    port: ref.port,
  });
  const at = schema.nodes.findIndex((candidate) => candidate.id === nodeId);
  const unpacked = version.body.nodes.map((inner) => ({
    ...inner,
    id: ids.get(inner.id) ?? inner.id,
  }));
  const nodes = [...rest.slice(0, at), ...unpacked, ...rest.slice(at)];
  const edges = schema.edges.flatMap((edge): Edge[] => {
    if (edge.to.nodeId === nodeId) {
      const input = version.inputs.find((candidate) => candidate.key === edge.to.port);
      return (input?.targets ?? []).map((target) => ({ from: edge.from, to: renamed(target) }));
    }
    if (edge.from.nodeId === nodeId) {
      const output = version.outputs.find((candidate) => candidate.key === edge.from.port);
      return output === undefined ? [] : [{ from: renamed(output.source), to: edge.to }];
    }
    return [edge];
  });
  const bodyEdges = version.body.edges.map((edge) => ({
    from: renamed(edge.from),
    to: renamed(edge.to),
  }));
  return {
    ok: true,
    schema: CellSchema.parse({ ...schema, nodes, edges: [...bodyEdges, ...edges] }),
    nodeIds: unpacked.map((entry) => entry.id),
  };
};
