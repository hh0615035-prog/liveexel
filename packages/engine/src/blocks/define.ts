// How a block is described, and the wrapper every block runs through. The wrapper (not each
// block) validates the config against its contracts schema, applies the Empty rule, checks
// input types against the ports and turns block errors into results.
import type {
  CellValue,
  NodeId,
  NodeKind,
  SchemaNode,
  UtcDateTime,
  ValueKind,
} from '@livetables/contracts';
import {
  BlockFailure,
  invalidConfigError,
  typeMismatch,
  type BlockError,
  type ErrorSite,
  type InvalidConfigError,
} from './errors.js';
import { EMPTY } from './values.js';

/** Node kinds that have a block in the registry. */
export type BlockKind = Extract<
  NodeKind,
  'logic' | 'switch' | 'math' | 'aggregate' | 'convert' | 'ifEmpty' | 'clock'
>;

/** The config type of a node kind, from contracts. */
export type ConfigOf<K extends NodeKind> = Extract<SchemaNode, { kind: K }>['config'];

/** Types a port accepts or produces: a list of value kinds, or `any` (every kind). */
export type PortTypes = readonly ValueKind[] | 'any';

/** A typed input or output port. */
export interface PortSpec {
  readonly key: string;
  readonly types: PortTypes;
}

/** What the caller of the engine supplies for a run. Nothing is read from the system. */
export interface EvaluationContext {
  /** The current time, as decided by the caller (the clock block's value). */
  readonly now: UtcDateTime;
}

/** What a block's evaluate function sees besides its inputs. */
export interface BlockContext extends EvaluationContext, ErrorSite {
  readonly nodeId: NodeId;
}

/** Input values by port key, after the wrapper's checks; a missing input reads as Empty. */
export type BlockInputs = Readonly<Record<string, CellValue>>;
export type BlockOutputs = Readonly<Record<string, CellValue>>;

export type BlockOutcome =
  | { readonly ok: true; readonly outputs: BlockOutputs }
  | { readonly ok: false; readonly error: BlockError };

/** The part of a zod schema the registry uses (contracts' config schemas fit it). */
export interface ConfigSchema<Config> {
  safeParse(
    input: unknown,
  ):
    | { readonly success: true; readonly data: Config }
    | { readonly success: false; readonly error: { readonly issues: readonly ConfigIssue[] } };
}

interface ConfigIssue {
  readonly path: readonly PropertyKey[];
}

/** A config problem beyond the schema, found by a block's `checkConfig`. */
export interface ConfigProblem {
  readonly path: readonly (string | number)[];
  readonly reason: InvalidConfigError['reason'];
}

/** Everything that defines one block. `evaluate` must be pure: no I/O, clock or randomness. */
export interface BlockSpec<K extends BlockKind> {
  readonly kind: K;
  /** The node kind's config schema from contracts. */
  readonly configSchema: ConfigSchema<ConfigOf<K>>;
  readonly inputs: (config: ConfigOf<K>) => readonly PortSpec[];
  readonly outputs: (config: ConfigOf<K>) => readonly PortSpec[];
  /** Rules the schema cannot express (such as options that apply to one operator only). */
  readonly checkConfig?: (config: ConfigOf<K>) => ConfigProblem | undefined;
  /** Only `ifEmpty` sets this: it receives Empty inputs instead of producing Empty. */
  readonly acceptsEmpty?: true;
  /** Computes the outputs. Raise errors with the helpers in errors.ts. */
  readonly evaluate: (
    config: ConfigOf<K>,
    inputs: BlockInputs,
    context: BlockContext,
  ) => BlockOutputs;
}

/** A node's block, ready to evaluate: its ports for this config and its evaluate function. */
export interface PreparedBlock {
  readonly kind: BlockKind;
  readonly inputs: readonly PortSpec[];
  readonly outputs: readonly PortSpec[];
  evaluate(
    inputs: Readonly<Record<string, CellValue | undefined>>,
    context: EvaluationContext,
  ): BlockOutcome;
}

export type PrepareResult =
  | { readonly ok: true; readonly block: PreparedBlock }
  | { readonly ok: false; readonly error: InvalidConfigError };

/** A registered block. `prepare` validates a node's config and fixes its ports. */
export interface BlockDefinition {
  readonly kind: BlockKind;
  readonly configSchema: ConfigSchema<unknown>;
  prepare(nodeId: NodeId, config: unknown): PrepareResult;
}

export const accepts = (types: PortTypes, kind: ValueKind): boolean =>
  types === 'any' || types.includes(kind);

const issuePath = (issues: readonly ConfigIssue[]): (string | number)[] =>
  (issues[0]?.path ?? []).map((part) => (typeof part === 'number' ? part : String(part)));

const runEvaluate = (evaluate: () => BlockOutputs): BlockOutcome => {
  try {
    return { ok: true, outputs: evaluate() };
  } catch (error: unknown) {
    if (error instanceof BlockFailure) return { ok: false, error: error.error };
    throw error;
  }
};

/** Turns a block spec into a registry entry. */
export const defineBlock = <K extends BlockKind>(spec: BlockSpec<K>): BlockDefinition => ({
  kind: spec.kind,
  configSchema: spec.configSchema,
  prepare(nodeId, rawConfig) {
    const site: ErrorSite = { nodeId };
    const parsed = spec.configSchema.safeParse(rawConfig);
    if (!parsed.success) {
      return {
        ok: false,
        error: invalidConfigError(site, issuePath(parsed.error.issues), 'schema'),
      };
    }
    const config = parsed.data;
    const problem = spec.checkConfig?.(config);
    if (problem !== undefined) {
      return { ok: false, error: invalidConfigError(site, problem.path, problem.reason) };
    }

    const inputPorts = Object.freeze([...spec.inputs(config)]);
    const outputPorts = Object.freeze([...spec.outputs(config)]);
    const emptyOutputs = (): BlockOutputs =>
      Object.fromEntries(outputPorts.map((port) => [port.key, EMPTY]));

    return {
      ok: true,
      block: {
        kind: spec.kind,
        inputs: inputPorts,
        outputs: outputPorts,
        evaluate(rawInputs, context) {
          return runEvaluate(() => {
            const blockContext: BlockContext = { nodeId, now: context.now };
            const inputs: Record<string, CellValue> = {};
            for (const port of inputPorts) {
              inputs[port.key] = Object.hasOwn(rawInputs, port.key)
                ? (rawInputs[port.key] ?? EMPTY)
                : EMPTY;
            }
            // The Empty rule: an Empty input gives Empty outputs (except for ifEmpty).
            if (
              spec.acceptsEmpty !== true &&
              inputPorts.some((p) => inputs[p.key]?.type === 'empty')
            ) {
              return emptyOutputs();
            }
            for (const port of inputPorts) {
              const value = inputs[port.key] ?? EMPTY;
              if (value.type !== 'empty' && !accepts(port.types, value.type)) {
                typeMismatch(
                  blockContext,
                  port.key,
                  port.types === 'any' ? [] : port.types,
                  value.type,
                );
              }
            }
            return spec.evaluate(config, inputs, blockContext);
          });
        },
      },
    };
  },
});

/** A single `value` output. */
export const valueOutput = (value: CellValue): BlockOutputs => ({ value });

/** Reads an input after the wrapper's checks (missing means Empty). */
export const input = (inputs: BlockInputs, key: string): CellValue => inputs[key] ?? EMPTY;
