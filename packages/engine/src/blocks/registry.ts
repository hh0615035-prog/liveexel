// The block registry: one definition per node kind that the engine evaluates itself.
import type { CellValue, NodeId } from '@livetables/contracts';
import { aggregateBlock } from './aggregate.js';
import { convertBlock } from './convert.js';
import type {
  BlockDefinition,
  BlockKind,
  BlockOutcome,
  EvaluationContext,
  PrepareResult,
} from './define.js';
import { invalidConfigError } from './errors.js';
import { clockBlock, ifEmptyBlock } from './input-blocks.js';
import { logicBlock, switchBlock } from './logic.js';
import { mathBlock } from './math.js';

const definitions: readonly BlockDefinition[] = [
  logicBlock,
  switchBlock,
  mathBlock,
  aggregateBlock,
  convertBlock,
  ifEmptyBlock,
  clockBlock,
];

/** Every registered block, by kind. */
export const blockRegistry: ReadonlyMap<BlockKind, BlockDefinition> = new Map(
  definitions.map((definition) => [definition.kind, definition]),
);

/** Registered kinds in registration order. */
export const blockKinds: readonly BlockKind[] = Object.freeze(definitions.map((d) => d.kind));

export const isBlockKind = (kind: string): kind is BlockKind =>
  blockRegistry.has(kind as BlockKind);

/** The block of a node kind, or undefined for kinds the registry does not evaluate. */
export const getBlock = (kind: string): BlockDefinition | undefined =>
  isBlockKind(kind) ? blockRegistry.get(kind) : undefined;

/** The parts of a schema node the registry reads. */
export interface BlockNode {
  readonly id: NodeId;
  readonly kind: string;
  readonly config: unknown;
}

/** Validates a node's config and returns its block with ports fixed for that config. */
export const prepareBlock = (node: BlockNode): PrepareResult => {
  const block = getBlock(node.kind);
  if (block === undefined) {
    return { ok: false, error: invalidConfigError({ nodeId: node.id }, ['kind'], 'unknownKind') };
  }
  return block.prepare(node.id, node.config);
};

/**
 * Evaluates one node: validates its config, applies the Empty rule and port types, and runs the
 * block. Inputs are keyed by port; a missing input is Empty. Pure: the same node, inputs and
 * context always give the same outcome. Block errors come back as `{ ok: false, error }`.
 */
export const evaluateBlock = (
  node: BlockNode,
  inputs: Readonly<Record<string, CellValue | undefined>>,
  context: EvaluationContext,
): BlockOutcome => {
  const prepared = prepareBlock(node);
  return prepared.ok ? prepared.block.evaluate(inputs, context) : prepared;
};
