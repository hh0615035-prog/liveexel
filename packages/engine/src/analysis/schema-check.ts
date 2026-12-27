// Static checks of one cell schema, bodies included, without evaluating it: node cycles, and
// edges whose output can only produce types the connected input does not accept. Types come from
// the block registry's ports, constants, and the column types of the cells cellRef nodes read.
// A port typed `any` (or a node that cannot run) matches everything, so only certain mismatches
// are reported. Iterative: no stack overflow on deeply nested bodies.
import type {
  CellId,
  CellSchema,
  CustomBlock,
  NodeId,
  Port,
  PortRef,
  ValueKind,
} from '@livetables/contracts';
import { CONVERSION_SOURCES } from '../blocks/convert.js';
import type { PortTypes } from '../blocks/define.js';
import {
  CELL_CONTEXT,
  compileSchema,
  type CompileContext,
  type CompiledNode,
} from '../schema/compile.js';
import { placeholdersOf } from '../schema/templates.js';
import type { EvaluationError } from '../schema/types.js';
import type { BodyPath, ConvertSuggestion } from './types.js';

export interface PortMismatch {
  readonly path: BodyPath;
  readonly from: PortRef;
  readonly to: PortRef;
  readonly produced: readonly ValueKind[];
  readonly accepted: readonly ValueKind[];
  readonly suggestion?: ConvertSuggestion;
}

export interface NodeCycle {
  readonly path: BodyPath;
  readonly cycle: readonly NodeId[];
}

/** A structural error of a schema or one of its bodies, found by compiling it (not a cycle). */
export interface SchemaError {
  readonly path: BodyPath;
  readonly error: EvaluationError;
}

export interface SchemaFindings {
  readonly cycles: readonly NodeCycle[];
  readonly mismatches: readonly PortMismatch[];
  /** Everything else compiling found: unknown nodes or ports, bad configs, unknown blocks. */
  readonly errors: readonly SchemaError[];
}

/** The type a cellRef reads from a cell: its column's type, or `any` when unknown. */
export type CellTypeOf = (cellId: CellId) => PortTypes;

const ANY = 'any';

/** Convert targets, in the order they are tried when the accepted types allow several. */
type ConvertTarget = ConvertSuggestion['to'];
const isConvertTarget = (kind: ValueKind): kind is ConvertTarget =>
  kind !== 'empty' && kind !== 'array';

// Nodes that cannot run (registry blocks with a bad config, external blocks with a bad
// template) have no prepared block and fall to `any` below.
/** A custom block port's declared type, as port types. */
const blockPortTypes = (ports: readonly Port[], key: string): PortTypes => {
  const type = ports.find((port) => port.key === key)?.type;
  return type === undefined || type === ANY ? ANY : [type];
};

const outputTypes = (entry: CompiledNode, port: string, cellType: CellTypeOf): PortTypes => {
  if (entry.prepared !== undefined) {
    return entry.prepared.outputs.find((spec) => spec.key === port)?.types ?? ANY;
  }
  if (entry.block !== undefined) return blockPortTypes(entry.block.outputs, port);
  const { node } = entry;
  switch (node.kind) {
    case 'constant':
      return [node.config.value.type];
    case 'cellRef':
      return cellType(node.config.ref.id);
    case 'bodyInput':
      return node.config.source === 'index' ? ['number'] : ANY;
    case 'repeat':
      return port === 'values' ? ['array'] : ANY;
    case 'map':
      return ['array'];
    default:
      return ANY;
  }
};

const inputTypes = (entry: CompiledNode, port: string): PortTypes => {
  if (entry.broken) return ANY;
  if (entry.prepared !== undefined) {
    return entry.prepared.inputs.find((spec) => spec.key === port)?.types ?? ANY;
  }
  if (entry.block !== undefined) return blockPortTypes(entry.block.inputs, port);
  const { node } = entry;
  switch (node.kind) {
    case 'map':
      // Its only input, `array`.
      return ['array'];
    case 'httpGet':
    case 'notify': {
      // A placeholder's value is turned into text; an input no template uses is never read.
      const template = node.kind === 'httpGet' ? node.config.urlTemplate : node.config.message;
      return placeholdersOf(template).includes(port) ? CONVERSION_SOURCES.text : ANY;
    }
    default:
      return ANY;
  }
};

/** The first accepted type a convert block can make from every produced type. */
export const suggestionFor = (
  produced: readonly ValueKind[],
  accepted: readonly ValueKind[],
): ConvertSuggestion | undefined => {
  for (const to of accepted) {
    if (!isConvertTarget(to)) continue;
    if (!produced.every((kind) => CONVERSION_SOURCES[to].includes(kind))) continue;
    return to === 'currency'
      ? { insert: 'convert', to, needsCurrency: true }
      : { insert: 'convert', to };
  }
  return undefined;
};

/** Why an output cannot feed an input: the types it makes, the types accepted, and the fix. */
export interface PortConflict {
  readonly produced: readonly ValueKind[];
  readonly accepted: readonly ValueKind[];
  /** Absent when no convert block yields an accepted type from every produced type. */
  readonly suggestion?: ConvertSuggestion;
}

/**
 * The conflict between an output's types and an input's, or undefined when they can meet. Only
 * certain conflicts count: `any` on either side matches, and so does Empty (it passes every port,
 * making the block's outputs Empty).
 */
export const portConflict = (
  producedTypes: PortTypes,
  acceptedTypes: PortTypes,
): PortConflict | undefined => {
  if (producedTypes === ANY || acceptedTypes === ANY) return undefined;
  const produced = producedTypes.filter((kind) => kind !== 'empty');
  if (produced.length === 0 || produced.some((kind) => acceptedTypes.includes(kind))) {
    return undefined;
  }
  const accepted = [...acceptedTypes];
  const suggestion = suggestionFor(produced, accepted);
  return suggestion === undefined ? { produced, accepted } : { produced, accepted, suggestion };
};

const mismatchOf = (
  path: BodyPath,
  from: PortRef,
  to: PortRef,
  producedTypes: PortTypes,
  acceptedTypes: PortTypes,
): PortMismatch | undefined => {
  const conflict = portConflict(producedTypes, acceptedTypes);
  return conflict === undefined ? undefined : { path, from, to, ...conflict };
};

/** The types each port of a schema's nodes makes (outputs) or accepts (inputs). */
export interface SchemaPortTypes {
  readonly output: (ref: PortRef) => PortTypes;
  readonly input: (ref: PortRef) => PortTypes;
}

/**
 * Port types of a cell's schema (its own nodes, not bodies), as checkSchema reads them. A port
 * the schema does not have, and every port of a node that cannot run, reads as `any`. Edges are
 * not needed: types come from each node's kind and config, and from the cells cellRef nodes read.
 */
export const schemaPortTypes = (
  schema: CellSchema,
  cellType: CellTypeOf,
  blocks: readonly CustomBlock[] = [],
): SchemaPortTypes => {
  // Without edges the schema compiles even when its edges make a loop.
  const compiled = compileSchema({ ...schema, edges: [] }, 0, [], { ...CELL_CONTEXT, blocks });
  const byId = new Map(compiled.order.map((entry) => [entry.node.id, entry]));
  return {
    output: (ref) => {
      const entry = byId.get(ref.nodeId);
      return entry === undefined || !entry.outputPorts.includes(ref.port)
        ? ANY
        : outputTypes(entry, ref.port, cellType);
    },
    input: (ref) => {
      const entry = byId.get(ref.nodeId);
      return entry === undefined || !entry.inputPorts.includes(ref.port)
        ? ANY
        : inputTypes(entry, ref.port);
    },
  };
};

/** Checks a cell's schema and every repeat / map body in it (not the custom blocks it uses). */
export const checkSchema = (
  schema: CellSchema,
  cellType: CellTypeOf,
  blocks: readonly CustomBlock[] = [],
): SchemaFindings => {
  const cycles: NodeCycle[] = [];
  const mismatches: PortMismatch[] = [];
  const errors: SchemaError[] = [];
  const pending: { schema: CellSchema; path: BodyPath }[] = [{ schema, path: [] }];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    const { path } = item;
    const context: CompileContext = {
      blocks,
      place: path.length === 0 ? 'cell' : 'loop',
      inBlock: false,
    };
    const compiled = compileSchema(item.schema, path.length, [], context);
    for (const error of compiled.errors) {
      if (error.code === 'CycleDetected') cycles.push({ path, cycle: error.cycle });
      else errors.push({ path, error });
    }
    const byId = new Map(compiled.order.map((entry) => [entry.node.id, entry]));
    for (const entry of compiled.order) {
      for (const port of entry.inputPorts) {
        const from = entry.sources.get(port);
        const source = from === undefined ? undefined : byId.get(from.nodeId);
        if (from === undefined || source === undefined) continue;
        const mismatch = mismatchOf(
          path,
          from,
          { nodeId: entry.node.id, port },
          outputTypes(source, from.port, cellType),
          inputTypes(entry, port),
        );
        if (mismatch !== undefined) mismatches.push(mismatch);
      }
    }
    // Bodies, in reverse so they are checked in node order.
    for (const node of [...item.schema.nodes].reverse()) {
      if (node.kind === 'repeat' || node.kind === 'map') {
        pending.push({ schema: node.config.body, path: [...path, node.id] });
      }
    }
  }
  return { cycles, mismatches, errors };
};
