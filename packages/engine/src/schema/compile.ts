// Turns a (sub)schema into an evaluation plan: checks its structure, fixes each node's ports,
// resolves which output feeds each input, and orders the nodes (ties broken by node ID).
import {
  findBlockVersion,
  versionOfNode,
  type CellSchema,
  type CustomBlock,
  type CustomBlockVersion,
  type NodeId,
  type PortRef,
  type SchemaNode,
} from '@livetables/contracts';
import type { PreparedBlock } from '../blocks/define.js';
import { isBlockKind, prepareBlock } from '../blocks/registry.js';
import { createDependencyGraph, topologicalSort } from '../graph/dependency-graph.js';
import { hasPlaceholderInOrigin, placeholdersOf } from './templates.js';
import type { EvaluationError, Scope } from './types.js';

export interface CompiledNode {
  readonly node: SchemaNode;
  readonly inputPorts: readonly string[];
  readonly outputPorts: readonly string[];
  /** The registry block, for registry kinds with a valid config. */
  readonly prepared: PreparedBlock | undefined;
  /** The custom block version a customBlock node expands into, when the workbook has it. */
  readonly block: CustomBlockVersion | undefined;
  /** Set when the node cannot run (bad config, unsupported kind): its outputs are Empty. */
  readonly broken: boolean;
  /** Which output feeds each connected input port. */
  readonly sources: ReadonlyMap<string, PortRef>;
}

export interface CompiledSchema {
  /** False on a structural problem (bad edges, cycle): nothing in the schema runs. */
  readonly ok: boolean;
  /** Structural and node errors, reported once per compile. */
  readonly errors: readonly EvaluationError[];
  /** Nodes in evaluation order. */
  readonly order: readonly CompiledNode[];
  /** The node whose `value` output is the schema's value, if any. */
  readonly valueNode: NodeId | undefined;
}

const VALUE = 'value';

/** Ports of kinds outside the registry. Declared ports (node.inputs) carry template inputs. */
const fixedPorts = (
  node: SchemaNode,
): { inputs: readonly string[]; outputs: readonly string[] } => {
  const declaredInputs = node.inputs.map((port) => port.key);
  switch (node.kind) {
    case 'constant':
    case 'cellRef':
    case 'bodyInput':
      return { inputs: [], outputs: [VALUE] };
    case 'repeat':
      return { inputs: ['initial'], outputs: [VALUE, 'values'] };
    case 'map':
      return { inputs: ['array'], outputs: [VALUE] };
    case 'httpGet':
      return { inputs: declaredInputs, outputs: [VALUE] };
    case 'notify':
    case 'setStyle':
      return { inputs: declaredInputs, outputs: [] };
    case 'sendToCell':
      return { inputs: [VALUE], outputs: [] };
    case 'comment':
      return { inputs: [], outputs: [] };
    default:
      // customBlock, and registry kinds whose config failed: their declared ports.
      return { inputs: declaredInputs, outputs: node.outputs.map((port) => port.key) };
  }
};

/** The input and output port keys of a node, as the engine connects edges to them. */
export interface NodePorts {
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
}

/**
 * A node's ports as compileSchema sees them: the registry block's ports when its config is
 * valid, otherwise the kind's fixed ports or the declared ones. For editors, which may only
 * connect edges to these.
 */
export const nodePorts = (node: SchemaNode): NodePorts => {
  if (isBlockKind(node.kind)) {
    const result = prepareBlock(node);
    if (result.ok) {
      return {
        inputs: result.block.inputs.map((port) => port.key),
        outputs: result.block.outputs.map((port) => port.key),
      };
    }
  }
  return fixedPorts(node);
};

/** Template problems of httpGet / notify, as a block InvalidConfig error. */
const templateError = (node: SchemaNode, scope: Scope): EvaluationError | undefined => {
  const declared = new Set(node.inputs.map((port) => port.key));
  const check = (template: string, field: string): EvaluationError | undefined => {
    const unknown = placeholdersOf(template).find((name) => !declared.has(name));
    if (unknown === undefined) return undefined;
    return {
      code: 'InvalidConfig',
      nodeId: node.id,
      path: [field],
      reason: 'unknownPlaceholder',
      port: unknown,
      scope,
    };
  };
  if (node.kind === 'httpGet') {
    if (hasPlaceholderInOrigin(node.config.urlTemplate)) {
      return {
        code: 'InvalidConfig',
        nodeId: node.id,
        path: ['urlTemplate'],
        reason: 'placeholderInOrigin',
        scope,
      };
    }
    return check(node.config.urlTemplate, 'urlTemplate');
  }
  if (node.kind === 'notify') return check(node.config.message, 'message');
  return undefined;
};

export const portKey = (ref: PortRef): string => `${ref.nodeId}\u0000${ref.port}`;

/** What holds a schema: a cell, a repeat / map node (its body), or a custom block (its body). */
export type SchemaPlace = 'cell' | 'loop' | 'block';

export interface CompileContext {
  /** The custom blocks customBlock nodes may use. */
  readonly blocks: readonly CustomBlock[];
  readonly place: SchemaPlace;
  /** Inside a custom block's body, at any depth (its repeat and map bodies too). */
  readonly inBlock: boolean;
}

/** A cell's own schema, with no custom blocks. */
export const CELL_CONTEXT: CompileContext = { blocks: [], place: 'cell', inBlock: false };

/** The context of a body held by a node in `context`: a loop body, or a custom block's body. */
export const bodyContext = (context: CompileContext, place: 'loop' | 'block'): CompileContext => ({
  blocks: context.blocks,
  place,
  inBlock: context.inBlock || place === 'block',
});

/** The ports of a custom block version, as its customBlock node shows them. */
export const blockPorts = (version: CustomBlockVersion): NodePorts => ({
  inputs: version.inputs.map((port) => port.key),
  outputs: version.outputs.map((port) => port.key),
});

/**
 * Compiles a schema found at body nesting `depth` (0 is the cell's own schema), held by what
 * `context` says.
 */
export const compileSchema = (
  schema: CellSchema,
  depth: number,
  scope: Scope,
  context: CompileContext = CELL_CONTEXT,
): CompiledSchema => {
  const errors: EvaluationError[] = [];
  let ok = true;
  const structural = (error: EvaluationError) => {
    errors.push(error);
    ok = false;
  };

  const compiled = new Map<
    NodeId,
    Omit<CompiledNode, 'sources'> & { sources: Map<string, PortRef> }
  >();
  for (const node of schema.nodes) {
    if (compiled.has(node.id)) {
      structural({ code: 'InvalidSchema', reason: 'duplicateNode', nodeId: node.id, scope });
      continue;
    }
    if ((depth === 0 || context.place === 'block') && node.kind === 'bodyInput') {
      // A custom block's body is no loop body: it has no iteration to read.
      structural({ code: 'InvalidSchema', reason: 'bodyInputOutsideBody', nodeId: node.id, scope });
    }
    if (context.inBlock && node.kind === 'cellRef') {
      // Blocks are reusable: they read their inputs, never a cell of one workbook.
      structural({ code: 'InvalidSchema', reason: 'cellRefInBlock', nodeId: node.id, scope });
    }
    if (depth > 0 && (node.kind === 'httpGet' || node.kind === 'notify')) {
      // External results are keyed by node ID, which cannot tell iterations apart.
      structural({ code: 'InvalidSchema', reason: 'externalInBody', nodeId: node.id, scope });
    }
    if (depth > 0 && (node.kind === 'setStyle' || node.kind === 'sendToCell')) {
      // One effect per node: iterations would compete for the same target.
      structural({ code: 'InvalidSchema', reason: 'effectInBody', nodeId: node.id, scope });
    }

    let prepared: PreparedBlock | undefined;
    let block: CustomBlockVersion | undefined;
    let broken = false;
    let ports = fixedPorts(node);
    if (isBlockKind(node.kind)) {
      const result = prepareBlock(node);
      if (result.ok) {
        prepared = result.block;
        ports = {
          inputs: result.block.inputs.map((port) => port.key),
          outputs: result.block.outputs.map((port) => port.key),
        };
      } else {
        errors.push({ ...result.error, scope });
        broken = true;
      }
    } else if (node.kind === 'customBlock') {
      const { blockId } = node.config;
      const version = versionOfNode(node.config);
      block = findBlockVersion(context.blocks, blockId, version);
      if (block === undefined) {
        errors.push({ code: 'UnknownBlock', nodeId: node.id, blockId, version, scope });
        broken = true;
      } else {
        ports = blockPorts(block);
      }
    } else {
      const problem = templateError(node, scope);
      if (problem !== undefined) {
        errors.push(problem);
        broken = true;
      }
    }
    compiled.set(node.id, {
      node,
      inputPorts: ports.inputs,
      outputPorts: ports.outputs,
      prepared,
      block,
      broken,
      sources: new Map(),
    });
  }

  const fedInputs = new Set<string>();
  const hasOutgoing = new Set<NodeId>();
  const graphEdges: { from: NodeId; to: NodeId }[] = [];
  for (const edge of schema.edges) {
    const from = compiled.get(edge.from.nodeId);
    const to = compiled.get(edge.to.nodeId);
    if (from === undefined || to === undefined) {
      const missing = from === undefined ? edge.from.nodeId : edge.to.nodeId;
      structural({ code: 'InvalidSchema', reason: 'unknownNode', nodeId: missing, scope });
      continue;
    }
    if (!from.outputPorts.includes(edge.from.port)) {
      structural({
        code: 'InvalidSchema',
        reason: 'unknownPort',
        nodeId: from.node.id,
        port: edge.from.port,
        scope,
      });
      continue;
    }
    if (!to.inputPorts.includes(edge.to.port)) {
      structural({
        code: 'InvalidSchema',
        reason: 'unknownPort',
        nodeId: to.node.id,
        port: edge.to.port,
        scope,
      });
      continue;
    }
    const target = portKey(edge.to);
    if (fedInputs.has(target)) {
      structural({
        code: 'InvalidSchema',
        reason: 'duplicateInput',
        nodeId: to.node.id,
        port: edge.to.port,
        scope,
      });
      continue;
    }
    fedInputs.add(target);
    to.sources.set(edge.to.port, edge.from);
    hasOutgoing.add(from.node.id);
    graphEdges.push({ from: from.node.id, to: to.node.id });
  }

  const graph = createDependencyGraph([...compiled.keys()], graphEdges);
  if (!graph.ok) {
    // Unreachable: duplicate nodes and unknown edge ends were filtered out above.
    return { ok: false, errors, order: [], valueNode: undefined };
  }
  const sorted = topologicalSort(graph.graph);
  if (!sorted.ok) {
    structural({ code: 'CycleDetected', cycle: sorted.cycle, scope });
    return { ok, errors, order: [], valueNode: undefined };
  }

  const order = sorted.order.flatMap((id) => {
    const entry = compiled.get(id);
    return entry === undefined ? [] : [entry];
  });
  // The schema's value: the `value` output of the last sink (no outgoing edge) in order.
  const sinks = order.filter(
    (entry) => entry.outputPorts.includes(VALUE) && !hasOutgoing.has(entry.node.id),
  );
  return { ok, errors, order, valueNode: sinks.at(-1)?.node.id };
};

/** The shape of a cell's schema that a rewrite (such as saving part of it as a block) keeps. */
export interface SchemaOutline {
  /** The node whose `value` output is the cell's value, if any. */
  readonly valueNode: NodeId | undefined;
  /** Whether its nodes depend on each other in a loop (then it has no value node). */
  readonly loop: boolean;
}

/** The outline of a cell's own schema, with the custom blocks `blocks` it may use. */
export const schemaOutline = (
  schema: CellSchema,
  blocks: readonly CustomBlock[] = [],
): SchemaOutline => {
  const compiled = compileSchema(schema, 0, [], { ...CELL_CONTEXT, blocks });
  return {
    valueNode: compiled.valueNode,
    loop: compiled.errors.some((error) => error.code === 'CycleDetected'),
  };
};
