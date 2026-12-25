// evaluateSchema: runs a cell's schema. Pure: everything comes from the arguments (cell values,
// external results, the current time and an injected clock for the time budget). External
// blocks never run here: they become requests for the host. Never throws: every problem is an
// entry in `errors`, and a budget that runs out stops the run with BUDGET_EXCEEDED.
import {
  CellSchema,
  CellValue,
  type CustomBlockId,
  type CustomBlockVersion,
  type Effect,
  maxDepth,
  maxMillis,
  maxNotifyMessageLength,
  maxRepeatIterations,
  maxSteps,
  type NodeId,
  type SchemaNode,
} from '@livetables/contracts';
import { toText } from '../blocks/convert.js';
import type { BlockContext } from '../blocks/define.js';
import { BlockFailure, invalidValue, typeMismatch } from '../blocks/errors.js';
import { EMPTY } from '../blocks/values.js';
import {
  bodyContext,
  CELL_CONTEXT,
  compileSchema,
  portKey,
  type CompileContext,
  type CompiledNode,
  type CompiledSchema,
} from './compile.js';
import { fillTemplate } from './templates.js';
import type {
  BudgetLimit,
  EvaluationError,
  EvaluationLimits,
  EvaluationResult,
  ExternalRequest,
  ExternalResults,
  Scope,
  SchemaInputs,
  TraceEntry,
} from './types.js';

/** The limits from contracts' limits.ts, with the host's clock. */
export const defaultEvaluationLimits = (clock: () => number): EvaluationLimits => ({
  maxSteps,
  maxDepth,
  maxMillis,
  maxRepeatIterations,
  clock,
});

/** A caller may lower a limit but never raise it above contracts' value. */
const capped = (value: number, max: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.min(Math.floor(value), max)) : max;

type Outputs = Readonly<Record<string, CellValue>>;

/** What one run of a (sub)schema gives: its value, and every node's outputs. */
interface SchemaRun {
  readonly value: CellValue;
  readonly results: ReadonlyMap<NodeId, Outputs>;
}

/** Values fed to input ports from outside a custom block's body, by portKey. */
type FedInputs = ReadonlyMap<string, CellValue>;
const NOTHING_FED: FedInputs = new Map();

/** What a body's bodyInput nodes read. */
interface BodyFrame {
  readonly index: CellValue;
  readonly item: CellValue;
  readonly previous: CellValue;
}

/** Stops the whole run; caught by evaluateSchema. */
class BudgetStop extends Error {
  readonly error: EvaluationError;
  constructor(error: EvaluationError) {
    super('BUDGET_EXCEEDED');
    this.error = error;
  }
}

const numberValue = (n: number): CellValue => ({ type: 'number', value: String(n) });

/** Static nesting depth of bodies, without recursion (runs before schema validation). */
const nestingDepth = (schema: unknown): number => {
  let deepest = 0;
  const stack: { readonly schema: unknown; readonly depth: number }[] = [{ schema, depth: 0 }];
  for (let entry = stack.pop(); entry !== undefined; entry = stack.pop()) {
    deepest = Math.max(deepest, entry.depth);
    const nodes: unknown =
      typeof entry.schema === 'object' && entry.schema !== null && 'nodes' in entry.schema
        ? entry.schema.nodes
        : undefined;
    if (!Array.isArray(nodes)) continue;
    for (const node of nodes as unknown[]) {
      if (typeof node !== 'object' || node === null || !('config' in node)) continue;
      const { config } = node;
      if (typeof config === 'object' && config !== null && 'body' in config) {
        stack.push({ schema: config.body, depth: entry.depth + 1 });
      }
    }
  }
  return deepest;
};

class Run {
  readonly limits: Omit<EvaluationLimits, 'clock'>;
  readonly trace: TraceEntry[] = [];
  readonly errors: EvaluationError[] = [];
  readonly requests: ExternalRequest[] = [];
  readonly effects: Effect[] = [];
  readonly compiled = new Map<CellSchema, CompiledSchema>();
  /** The custom blocks being expanded, outermost first (to catch a block using itself). */
  readonly expanding: CustomBlockId[] = [];
  readonly start: number;
  steps = 0;
  deepest = 0;
  mostIterations = 0;

  constructor(
    readonly inputs: SchemaInputs,
    readonly external: ExternalResults,
    readonly clock: () => number,
    limits: EvaluationLimits,
  ) {
    this.limits = {
      maxSteps: capped(limits.maxSteps, maxSteps),
      maxDepth: capped(limits.maxDepth, maxDepth),
      maxMillis: capped(limits.maxMillis, maxMillis),
      maxRepeatIterations: capped(limits.maxRepeatIterations, maxRepeatIterations),
    };
    this.start = clock();
  }

  elapsed(): number {
    return this.clock() - this.start;
  }

  /** For the result only: a clock that throws while reporting must not make the run throw. */
  safeElapsed(): number {
    try {
      return this.elapsed();
    } catch {
      return 0;
    }
  }

  stop(limit: BudgetLimit, max: number, used: number, scope: Scope, nodeId?: NodeId): never {
    const base = { code: 'BUDGET_EXCEEDED', limit, max, used, scope } as const;
    throw new BudgetStop(nodeId === undefined ? base : { ...base, nodeId });
  }

  /** Counts one node evaluation and checks the step and time budgets. */
  step(nodeId: NodeId, scope: Scope): void {
    if (this.steps >= this.limits.maxSteps) {
      this.stop('steps', this.limits.maxSteps, this.steps + 1, scope, nodeId);
    }
    this.steps += 1;
    const elapsed = this.elapsed();
    if (elapsed > this.limits.maxMillis)
      this.stop('millis', this.limits.maxMillis, elapsed, scope, nodeId);
  }

  compile(
    schema: CellSchema,
    depth: number,
    scope: Scope,
    context: CompileContext,
  ): CompiledSchema {
    const cached = this.compiled.get(schema);
    if (cached !== undefined) return cached;
    const compiled = compileSchema(schema, depth, scope, context);
    this.compiled.set(schema, compiled);
    this.errors.push(...compiled.errors);
    return compiled;
  }

  /**
   * Evaluates a schema. Input ports without an edge read `fed` (a custom block's inputs), else
   * Empty.
   */
  runSchema(
    schema: CellSchema,
    frame: BodyFrame | undefined,
    scope: Scope,
    depth: number,
    context: CompileContext,
    fed: FedInputs = NOTHING_FED,
  ): SchemaRun {
    const results = new Map<NodeId, Outputs>();
    const plan = this.compile(schema, depth, scope, context);
    if (!plan.ok) return { value: EMPTY, results };

    for (const entry of plan.order) {
      if (entry.node.kind === 'comment') continue;
      this.step(entry.node.id, scope);
      const inputs: Record<string, CellValue> = {};
      for (const port of entry.inputPorts) {
        const source = entry.sources.get(port);
        inputs[port] =
          source === undefined
            ? (fed.get(portKey({ nodeId: entry.node.id, port })) ?? EMPTY)
            : (results.get(source.nodeId)?.[source.port] ?? EMPTY);
      }
      const { outputs, error } = this.evaluateNode(entry, inputs, frame, scope, depth, context);
      results.set(entry.node.id, outputs);
      this.trace.push({
        order: this.trace.length,
        nodeId: entry.node.id,
        kind: entry.node.kind,
        scope,
        inputs,
        outputs,
        ...(error === undefined ? {} : { error }),
      });
    }
    const value =
      plan.valueNode === undefined ? EMPTY : (results.get(plan.valueNode)?.['value'] ?? EMPTY);
    return { value, results };
  }

  emptyOutputs(entry: CompiledNode): Outputs {
    return Object.fromEntries(entry.outputPorts.map((port) => [port, EMPTY]));
  }

  /** Records a block error raised while evaluating a node; its outputs become Empty. */
  failed(entry: CompiledNode, error: EvaluationError): { outputs: Outputs; error: string } {
    this.errors.push(error);
    return { outputs: this.emptyOutputs(entry), error: error.code };
  }

  evaluateNode(
    entry: CompiledNode,
    inputs: Readonly<Record<string, CellValue>>,
    frame: BodyFrame | undefined,
    scope: Scope,
    depth: number,
    context: CompileContext,
  ): { outputs: Outputs; error?: string } {
    const { node } = entry;
    if (entry.broken) return { outputs: this.emptyOutputs(entry) };
    if (entry.prepared !== undefined) {
      const outcome = entry.prepared.evaluate(inputs, { now: this.inputs.now });
      return outcome.ok
        ? { outputs: outcome.outputs }
        : this.failed(entry, { ...outcome.error, scope });
    }
    try {
      if (entry.block !== undefined && node.kind === 'customBlock') {
        return this.customBlock(entry, node, entry.block, inputs, scope, depth, context);
      }
      return { outputs: this.evaluateSpecial(node, inputs, frame, scope, depth, context) };
    } catch (error: unknown) {
      if (error instanceof BlockFailure) return this.failed(entry, { ...error.error, scope });
      throw error;
    }
  }

  /**
   * Expands a custom block: runs its body one level deeper, its inputs fed to the ports they
   * target, and gives what its outputs' source ports gave. Each body node counts as a step. An
   * input of a type other than its own (Empty passes) is a TypeMismatch of the node.
   */
  customBlock(
    entry: CompiledNode,
    node: Extract<SchemaNode, { kind: 'customBlock' }>,
    version: CustomBlockVersion,
    inputs: Readonly<Record<string, CellValue>>,
    scope: Scope,
    depth: number,
    context: CompileContext,
  ): { outputs: Outputs; error?: string } {
    const { blockId } = node.config;
    const seen = this.expanding.indexOf(blockId);
    if (seen !== -1) {
      return this.failed(entry, {
        code: 'RecursiveBlock',
        nodeId: node.id,
        cycle: [...this.expanding.slice(seen), blockId],
        scope,
      });
    }
    const blockContext: BlockContext = { nodeId: node.id, now: this.inputs.now };
    const fed = new Map<string, CellValue>();
    for (const input of version.inputs) {
      const value = inputs[input.key] ?? EMPTY;
      if (input.type !== 'any' && value.type !== 'empty' && value.type !== input.type) {
        typeMismatch(blockContext, input.key, [input.type], value.type);
      }
      for (const target of input.targets) fed.set(portKey(target), value);
    }
    const bodyDepth = this.enterBody(node, scope, depth);
    this.expanding.push(blockId);
    let body: SchemaRun;
    try {
      body = this.runSchema(
        version.body,
        undefined,
        [...scope, { nodeId: node.id, iteration: 0 }],
        bodyDepth,
        bodyContext(context, 'block'),
        fed,
      );
    } finally {
      this.expanding.pop();
    }
    const outputs: Record<string, CellValue> = {};
    for (const output of version.outputs) {
      outputs[output.key] = body.results.get(output.source.nodeId)?.[output.source.port] ?? EMPTY;
    }
    return { outputs };
  }

  /** Kinds outside the block registry. Block errors are thrown as BlockFailure. */
  evaluateSpecial(
    node: SchemaNode,
    inputs: Readonly<Record<string, CellValue>>,
    frame: BodyFrame | undefined,
    scope: Scope,
    depth: number,
    context: CompileContext,
  ): Outputs {
    const blockContext: BlockContext = { nodeId: node.id, now: this.inputs.now };
    switch (node.kind) {
      case 'constant':
        return { value: node.config.value };
      case 'cellRef': {
        const { cells } = this.inputs;
        const id = node.config.ref.id;
        return { value: Object.hasOwn(cells, id) ? (cells[id] ?? EMPTY) : EMPTY };
      }
      case 'bodyInput':
        return { value: frame === undefined ? EMPTY : frame[node.config.source] };
      case 'repeat':
        return this.repeat(node, inputs['initial'] ?? EMPTY, scope, depth, context);
      case 'map':
        return this.map(node, blockContext, inputs['array'] ?? EMPTY, scope, depth, context);
      case 'httpGet': {
        if (Object.values(inputs).some((value) => value.type === 'empty')) return { value: EMPTY };
        const url = fillTemplate(node.config.urlTemplate, (name) =>
          encodeURIComponent(toText(blockContext, inputs[name] ?? EMPTY)),
        );
        if (Object.hasOwn(this.external, node.id))
          return { value: this.external[node.id] ?? EMPTY };
        this.requests.push({
          kind: 'httpGet',
          nodeId: node.id,
          url,
          cacheTtlSeconds: node.config.cacheTtlSeconds,
          ...(node.config.secretRef === undefined ? {} : { secretRef: node.config.secretRef }),
          ...(node.config.headers === undefined || node.config.headers.length === 0
            ? {}
            : { headers: node.config.headers }),
        });
        return { value: EMPTY };
      }
      case 'notify': {
        if (Object.values(inputs).some((value) => value.type === 'empty')) return {};
        const message = fillTemplate(node.config.message, (name) =>
          toText(blockContext, inputs[name] ?? EMPTY),
        );
        if (message.length > maxNotifyMessageLength)
          invalidValue(blockContext, 'message', 'tooLong');
        this.requests.push({
          kind: 'notify',
          nodeId: node.id,
          channel: node.config.channel,
          message,
          recipients: node.config.recipients,
        });
        return {};
      }
      case 'setStyle': {
        // Applies when every input is present and none is false (inputs act as conditions).
        const off = Object.values(inputs).some(
          (value) => value.type === 'empty' || (value.type === 'boolean' && !value.value),
        );
        if (!off) {
          this.effects.push({
            kind: 'setStyle',
            target: node.config.target.id,
            priority: node.config.priority ?? 0,
            sourceNodeId: node.id,
            style: node.config.style,
          });
        }
        return {};
      }
      case 'sendToCell': {
        const value = inputs['value'] ?? EMPTY;
        if (value.type !== 'empty') {
          this.effects.push({
            kind: 'sendToCell',
            target: node.config.target.id,
            priority: node.config.priority ?? 0,
            sourceNodeId: node.id,
            value,
          });
        }
        return {};
      }
      case 'comment':
        return {};
      default:
        // Registry kinds have `prepared` or are broken; customBlock has `block` or is broken.
        throw new Error(`evaluateSpecial: unexpected kind ${node.kind}`);
    }
  }

  enterBody(node: SchemaNode, scope: Scope, depth: number): number {
    const bodyDepth = depth + 1;
    if (bodyDepth > this.limits.maxDepth)
      this.stop('depth', this.limits.maxDepth, bodyDepth, scope, node.id);
    this.deepest = Math.max(this.deepest, bodyDepth);
    return bodyDepth;
  }

  checkIterations(node: SchemaNode, count: number, scope: Scope): void {
    if (count > this.limits.maxRepeatIterations) {
      this.stop('repeatIterations', this.limits.maxRepeatIterations, count, scope, node.id);
    }
    this.mostIterations = Math.max(this.mostIterations, count);
  }

  repeat(
    node: Extract<SchemaNode, { kind: 'repeat' }>,
    initial: CellValue,
    scope: Scope,
    depth: number,
    context: CompileContext,
  ): Outputs {
    const count = node.config.iterations;
    this.checkIterations(node, count, scope);
    const bodyDepth = this.enterBody(node, scope, depth);
    const inBody = bodyContext(context, 'loop');
    const values: CellValue[] = [];
    let previous = initial;
    for (let index = 0; index < count; index += 1) {
      const frame: BodyFrame = { index: numberValue(index), item: EMPTY, previous };
      previous = this.runSchema(
        node.config.body,
        frame,
        [...scope, { nodeId: node.id, iteration: index }],
        bodyDepth,
        inBody,
      ).value;
      values.push(previous);
    }
    return { value: previous, values: { type: 'array', items: values } };
  }

  map(
    node: Extract<SchemaNode, { kind: 'map' }>,
    blockContext: BlockContext,
    array: CellValue,
    scope: Scope,
    depth: number,
    context: CompileContext,
  ): Outputs {
    // The Empty rule: an Empty array gives an Empty result.
    if (array.type === 'empty') return { value: EMPTY };
    if (array.type !== 'array') return typeMismatch(blockContext, 'array', ['array'], array.type);
    this.checkIterations(node, array.items.length, scope);
    const bodyDepth = this.enterBody(node, scope, depth);
    const inBody = bodyContext(context, 'loop');
    const values: CellValue[] = [];
    let previous: CellValue = EMPTY;
    for (const [index, item] of array.items.entries()) {
      const frame: BodyFrame = { index: numberValue(index), item, previous };
      previous = this.runSchema(
        node.config.body,
        frame,
        [...scope, { nodeId: node.id, iteration: index }],
        bodyDepth,
        inBody,
      ).value;
      values.push(previous);
    }
    return { value: { type: 'array', items: values } };
  }

  result(value: CellValue, stopped: boolean): EvaluationResult {
    return {
      value,
      trace: this.trace,
      errors: this.errors,
      externalRequests: stopped ? [] : this.requests,
      effects: stopped ? [] : this.effects,
      budgetUsed: {
        steps: this.steps,
        depth: this.deepest,
        millis: this.safeElapsed(),
        repeatIterations: this.mostIterations,
      },
    };
  }
}

/** Checks the arguments; returns the problems (empty when the run may start). */
const checkArguments = (
  schema: unknown,
  inputs: SchemaInputs,
  external: ExternalResults,
  run: Run,
): EvaluationError[] => {
  const depth = nestingDepth(schema);
  if (depth > run.limits.maxDepth) {
    return [
      { code: 'BUDGET_EXCEEDED', limit: 'depth', max: run.limits.maxDepth, used: depth, scope: [] },
    ];
  }
  const problems: EvaluationError[] = [];
  const parsed = CellSchema.safeParse(schema);
  if (!parsed.success) {
    const path = (parsed.error.issues[0]?.path ?? []).map((part) =>
      typeof part === 'number' ? part : String(part),
    );
    problems.push({ code: 'InvalidSchema', reason: 'schema', path, scope: [] });
  }
  for (const [key, value] of Object.entries(inputs.cells)) {
    if (!CellValue.safeParse(value).success) {
      problems.push({
        code: 'InvalidSchema',
        reason: 'invalidInput',
        path: ['cells', key],
        scope: [],
      });
    }
  }
  for (const [key, value] of Object.entries(external)) {
    if (!CellValue.safeParse(value).success) {
      problems.push({ code: 'InvalidSchema', reason: 'invalidExternal', path: [key], scope: [] });
    }
  }
  return problems;
};

/**
 * Evaluates a cell's schema.
 * - `inputs`: values of the referenced cells, and the current time for clock blocks;
 * - `external`: httpGet results by node ID from the host's previous round;
 * - `limits`: steps, body depth, milliseconds (by `limits.clock`) and repeat / map iterations,
 *   capped at contracts' limits.
 * httpGet nodes without a result yield Empty and a request in `externalRequests`; the host
 * performs it and calls again with the result in `external`. notify nodes yield requests too.
 * Never throws.
 */
export const evaluateSchema = (
  schema: CellSchema,
  inputs: SchemaInputs,
  external: ExternalResults,
  limits: EvaluationLimits,
): EvaluationResult => {
  let run: Run;
  try {
    run = new Run(inputs, external, limits.clock, limits);
  } catch {
    return {
      value: EMPTY,
      trace: [],
      errors: [{ code: 'InternalError', scope: [] }],
      externalRequests: [],
      effects: [],
      budgetUsed: { steps: 0, depth: 0, millis: 0, repeatIterations: 0 },
    };
  }
  try {
    const problems = checkArguments(schema, inputs, external, run);
    if (problems.length > 0) {
      run.errors.push(...problems);
      return run.result(EMPTY, true);
    }
    const context: CompileContext = { ...CELL_CONTEXT, blocks: inputs.blocks ?? [] };
    const { value } = run.runSchema(schema, undefined, [], 0, context);
    return run.result(value, false);
  } catch (error: unknown) {
    run.errors.push(
      error instanceof BudgetStop ? error.error : { code: 'InternalError', scope: [] },
    );
    return run.result(EMPTY, true);
  }
};

/**
 * The requests the host must perform for this schema and these cell values, before any
 * external result is known: httpGet requests whose inputs are available, and notify requests.
 * Pure. Uses contracts' limits; the time budget is not applied (no clock is involved).
 */
export const collectExternalRequests = (
  schema: CellSchema,
  inputs: SchemaInputs,
): readonly ExternalRequest[] =>
  evaluateSchema(
    schema,
    inputs,
    {},
    defaultEvaluationLimits(() => 0),
  ).externalRequests;
