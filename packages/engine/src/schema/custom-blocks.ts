// Custom blocks: what a schema uses, and the rules a block must keep to be saved. A block may
// not use itself, directly or through other blocks; saved versions never change, new ones are
// added after them; each version's body is a valid block body (no cell reads, no external or
// effect blocks, no loop inputs at its top), and its inputs and outputs name real ports.
import {
  versionOfNode,
  type CellSchema,
  type CustomBlock,
  type CustomBlockId,
  type CustomBlockVersion,
  type NodeId,
  type Workbook,
} from '@livetables/contracts';
import { sameData } from '../operations/same-data.js';
import { bodyContext, compileSchema, portKey, type CompileContext } from './compile.js';
import type { EvaluationError } from './types.js';

/** One customBlock node of a schema: the block and version it uses. */
export interface BlockUse {
  readonly nodeId: NodeId;
  readonly blockId: CustomBlockId;
  readonly version: number;
}

/** Every customBlock node of a schema, repeat and map bodies included (not inside blocks). */
export const blockUsesOf = (schema: CellSchema): BlockUse[] => {
  const uses: BlockUse[] = [];
  const pending: CellSchema[] = [schema];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    for (const node of current.nodes) {
      if (node.kind === 'customBlock') {
        uses.push({
          nodeId: node.id,
          blockId: node.config.blockId,
          version: versionOfNode(node.config),
        });
      } else if (node.kind === 'repeat' || node.kind === 'map') {
        pending.push(node.config.body);
      }
    }
  }
  return uses;
};

/** Every customBlock node of every version of `block`. */
const usesOfBlock = (block: CustomBlock): BlockUse[] =>
  block.versions.flatMap((entry) => blockUsesOf(entry.body));

/** The block IDs any version of `block` uses. */
const referencedBy = (block: CustomBlock): Set<CustomBlockId> =>
  new Set(usesOfBlock(block).map((use) => use.blockId));

/**
 * The blocks a schema needs to run: those it uses and, through their used versions, the blocks
 * those use, in library order. Blocks the library lacks are left out.
 */
export const blocksUsedBy = (blocks: readonly CustomBlock[], schema: CellSchema): CustomBlock[] => {
  const byId = new Map(blocks.map((block) => [block.id, block]));
  const needed = new Set<CustomBlockId>();
  const pending = blockUsesOf(schema);
  for (let use = pending.pop(); use !== undefined; use = pending.pop()) {
    if (needed.has(use.blockId)) continue;
    const block = byId.get(use.blockId);
    if (block === undefined) continue;
    needed.add(use.blockId);
    for (const entry of block.versions) pending.push(...blockUsesOf(entry.body));
  }
  return blocks.filter((block) => needed.has(block.id));
};

/**
 * The way `candidate` would use itself, as a closed path of block IDs (`[a, b, a]`), when saved
 * into `blocks` (replacing the block with its ID); undefined when it would not.
 */
export const blockCycle = (
  blocks: readonly CustomBlock[],
  candidate: CustomBlock,
): CustomBlockId[] | undefined => {
  const library = new Map(blocks.map((block) => [block.id, block]));
  library.set(candidate.id, candidate);
  // Depth-first from the candidate; `path` is the chain that led to each block.
  const visited = new Set<CustomBlockId>();
  const stack: { readonly id: CustomBlockId; readonly path: readonly CustomBlockId[] }[] = [
    { id: candidate.id, path: [candidate.id] },
  ];
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const block = library.get(item.id);
    if (block === undefined) continue;
    for (const next of [...referencedBy(block)].sort().reverse()) {
      if (next === candidate.id) return [...item.path, next];
      if (visited.has(next)) continue;
      visited.add(next);
      stack.push({ id: next, path: [...item.path, next] });
    }
  }
  return undefined;
};

/** Why a block cannot be saved. */
export type CustomBlockProblem =
  | { readonly code: 'BlockCycle'; readonly cycle: readonly CustomBlockId[] }
  | {
      /** `to` changes or renumbers a version that was already saved. */
      readonly code: 'VersionsChanged';
    }
  | {
      /** A body problem of a new version: the first error compiling it. */
      readonly code: 'InvalidBody';
      readonly version: number;
      readonly error: EvaluationError;
    }
  | {
      /**
       * An input targets a port its body does not have, or one an edge already feeds, or that
       * another input feeds; or an output's source is not an output port of its body.
       */
      readonly code: 'InvalidPort';
      readonly version: number;
      readonly port: string;
      readonly reason: 'unknownTarget' | 'targetFed' | 'unknownSource';
    };

/** The first compile error of a version's body and of the repeat / map bodies in it. */
const bodyProblem = (
  blocks: readonly CustomBlock[],
  version: CustomBlockVersion,
): EvaluationError | undefined => {
  const top: CompileContext = { blocks, place: 'block', inBlock: true };
  const pending: { schema: CellSchema; depth: number; context: CompileContext }[] = [
    { schema: version.body, depth: 1, context: top },
  ];
  for (let item = pending.shift(); item !== undefined; item = pending.shift()) {
    const compiled = compileSchema(item.schema, item.depth, [], item.context);
    const [first] = compiled.errors;
    if (first !== undefined) return first;
    for (const node of item.schema.nodes) {
      if (node.kind === 'repeat' || node.kind === 'map') {
        pending.push({
          schema: node.config.body,
          depth: item.depth + 1,
          context: bodyContext(item.context, 'loop'),
        });
      }
    }
  }
  return undefined;
};

const portProblem = (
  blocks: readonly CustomBlock[],
  version: CustomBlockVersion,
): CustomBlockProblem | undefined => {
  const compiled = compileSchema(version.body, 1, [], { blocks, place: 'block', inBlock: true });
  const byId = new Map(compiled.order.map((entry) => [entry.node.id, entry]));
  const fed = new Set(version.body.edges.map((edge) => portKey(edge.to)));
  const problem = (
    port: string,
    reason: Extract<CustomBlockProblem, { code: 'InvalidPort' }>['reason'],
  ) => ({ code: 'InvalidPort', version: version.version, port, reason }) as const;
  for (const input of version.inputs) {
    for (const target of input.targets) {
      const entry = byId.get(target.nodeId);
      if (entry === undefined || !entry.inputPorts.includes(target.port)) {
        return problem(input.key, 'unknownTarget');
      }
      const key = portKey(target);
      if (fed.has(key)) return problem(input.key, 'targetFed');
      fed.add(key);
    }
  }
  for (const output of version.outputs) {
    const entry = byId.get(output.source.nodeId);
    if (entry === undefined || !entry.outputPorts.includes(output.source.port)) {
      return problem(output.key, 'unknownSource');
    }
  }
  return undefined;
};

/**
 * Why `to` cannot replace `from` (null: a new block) in `blocks`, or undefined when it can:
 * saved versions kept as they are, new versions valid, and no use of itself. `to` may keep only
 * the first saved versions (undoing added ones); whether the rest are unused is checked apart,
 * with blockUserOf.
 */
export const customBlockProblem = (
  blocks: readonly CustomBlock[],
  from: CustomBlock | null,
  to: CustomBlock,
): CustomBlockProblem | undefined => {
  const saved = from?.versions ?? [];
  const kept = Math.min(saved.length, to.versions.length);
  if (!sameData(to.versions.slice(0, kept), saved.slice(0, kept))) {
    return { code: 'VersionsChanged' };
  }
  const cycle = blockCycle(blocks, to);
  if (cycle !== undefined) return { code: 'BlockCycle', cycle };
  const library = [...blocks.filter((block) => block.id !== to.id), to];
  for (const version of to.versions.slice(saved.length)) {
    const error = bodyProblem(library, version);
    if (error !== undefined) return { code: 'InvalidBody', version: version.version, error };
    const port = portProblem(library, version);
    if (port !== undefined) return port;
  }
  return undefined;
};

/** What uses a block: a cell's schema, or another block. */
export type BlockUser =
  | { readonly kind: 'cell'; readonly cellId: string }
  | { readonly kind: 'block'; readonly blockId: CustomBlockId };

/**
 * The first cell or other block that uses block `blockId` at version `fromVersion` or later
 * (default: any version), if any.
 */
export const blockUserOf = (
  workbook: Workbook,
  blockId: CustomBlockId,
  fromVersion = 1,
): BlockUser | undefined => {
  const usesIt = (uses: readonly BlockUse[]) =>
    uses.some((use) => use.blockId === blockId && use.version >= fromVersion);
  for (const table of workbook.tables) {
    for (const cell of table.cells) {
      if (cell.schema !== undefined && usesIt(blockUsesOf(cell.schema))) {
        return { kind: 'cell', cellId: cell.id };
      }
    }
  }
  const other = (workbook.customBlocks ?? []).find(
    (block) => block.id !== blockId && usesIt(usesOfBlock(block)),
  );
  return other === undefined ? undefined : { kind: 'block', blockId: other.id };
};
