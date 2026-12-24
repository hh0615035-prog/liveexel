// Debugging a draft: one run of the draft schema by the engine, kept whole (its trace, errors and
// requests) so the editor can step through it. External blocks follow the engine's protocol: the
// engine asks for httpGet results, the host answers with each block's recorded sample and runs it
// again; requests no sample answers stay open. notify requests are only shown, never sent.
import type { CellSchema, CellValue, NodeId, Workbook } from '@livetables/contracts';
import {
  defaultEvaluationLimits,
  evaluateSchema,
  linksOf,
  type BudgetUsed,
  type EvaluationError,
  type ExternalRequest,
  type TraceEntry,
} from '@livetables/engine';
import { withLocalValues } from '../evaluation/session.js';
import { edgeIdsOf } from './graph.js';
import type { RunClock } from './run.js';

export type HttpRequest = Extract<ExternalRequest, { readonly kind: 'httpGet' }>;
export type NotifyRequest = Extract<ExternalRequest, { readonly kind: 'notify' }>;

export interface DebugRun {
  /** The schema's value (Empty when the run failed: the cell would keep its last value). */
  readonly value: CellValue;
  readonly errors: readonly EvaluationError[];
  /** Every node the run evaluated, in the order they finished. */
  readonly trace: readonly TraceEntry[];
  /** httpGet requests the engine made that a recorded sample answered. */
  readonly sampled: readonly HttpRequest[];
  /** httpGet requests no sample answers: the value waits for them. */
  readonly missing: readonly HttpRequest[];
  /** What notify blocks would send. Nothing is sent. */
  readonly notify: readonly NotifyRequest[];
  readonly budgetUsed: BudgetUsed;
}

const isHttp = (request: ExternalRequest): request is HttpRequest => request.kind === 'httpGet';
const isNotify = (request: ExternalRequest): request is NotifyRequest => request.kind === 'notify';

/** The recorded sample of each httpGet block of the schema, by node ID. */
const samplesOf = (schema: CellSchema): Map<string, CellValue> => {
  const samples = new Map<string, CellValue>();
  for (const node of schema.nodes) {
    if (node.kind === 'httpGet' && node.config.sample !== undefined) {
      samples.set(node.id, node.config.sample);
    }
  }
  return samples;
};

const valuesById = (workbook: Workbook): Map<string, CellValue> =>
  new Map(workbook.tables.flatMap((table) => table.cells.map((cell) => [cell.id, cell.value])));

/**
 * Runs the draft schema once with the values the page shows now (`local` over the stored ones).
 * A cell that is not stored reads as Empty. Pure apart from the clock.
 */
export const debugSchema = (
  workbook: Workbook,
  schema: CellSchema,
  local: ReadonlyMap<string, CellValue>,
  clock: RunClock,
): DebugRun => {
  const values = valuesById(withLocalValues(workbook, local));
  const cells: Record<string, CellValue> = {};
  for (const { ref } of linksOf(schema).reads) {
    const value = values.get(ref.id);
    if (value !== undefined) cells[ref.id] = value;
  }
  const inputs = { cells, now: clock.now, blocks: workbook.customBlocks ?? [] };
  const limits = defaultEvaluationLimits(clock.millis);
  const samples = samplesOf(schema);

  // The protocol: run, answer the requests a sample answers, run again; one round per answer at
  // most, since a URL may need another block's result first.
  const external: Record<string, CellValue> = {};
  const sampled: HttpRequest[] = [];
  let result = evaluateSchema(schema, inputs, external, limits);
  for (let round = 0; round < samples.size; round += 1) {
    // The engine asks only for results it does not have yet.
    const fresh = result.externalRequests.filter(isHttp).flatMap((request) => {
      const sample = samples.get(request.nodeId);
      return sample === undefined ? [] : [{ request, sample }];
    });
    if (fresh.length === 0) break;
    for (const { request, sample } of fresh) {
      external[request.nodeId] = sample;
      sampled.push(request);
    }
    result = evaluateSchema(schema, inputs, external, limits);
  }
  return {
    value: result.value,
    errors: result.errors,
    trace: result.trace,
    sampled,
    missing: result.externalRequests.filter(isHttp),
    notify: result.externalRequests.filter(isNotify),
    budgetUsed: result.budgetUsed,
  };
};

// ---- stepping through the trace ----------------------------------------------------------------

/** The longest value an edge shows while debugging; longer ones end with an ellipsis. */
export const MAX_EDGE_LABEL_LENGTH = 24;

/** The node of the graph a trace entry shows on: its own, or the repeat or map node around it. */
export const shownNodeOf = (entry: TraceEntry): NodeId => entry.scope[0]?.nodeId ?? entry.nodeId;

/** The step where a node of the graph finished; -1 when it did not run. */
export const stepOfNode = (trace: readonly TraceEntry[], nodeId: string): number =>
  trace.findIndex((entry) => entry.scope.length === 0 && entry.nodeId === nodeId);

/** The nodes of the graph that finished, in the order they did. */
export const nodesInTrace = (trace: readonly TraceEntry[]): NodeId[] =>
  trace.filter((entry) => entry.scope.length === 0).map((entry) => entry.nodeId);

/** A step kept inside the trace (the last step when the trace is shorter). */
export const clampStep = (trace: readonly TraceEntry[], step: number): number =>
  Math.max(0, Math.min(step, trace.length - 1));

/**
 * The value on each edge of the graph at a step: what its source output gave by then (its last
 * value, when the source ran in several rounds). Edges whose source has not run yet have none.
 * Keyed by edge ID.
 */
export const edgeValuesAt = (
  schema: CellSchema,
  trace: readonly TraceEntry[],
  step: number,
): Map<string, CellValue> => {
  const latest = new Map<string, Readonly<Record<string, CellValue>>>();
  for (const entry of trace.slice(0, step + 1)) {
    if (entry.scope.length === 0) latest.set(entry.nodeId, entry.outputs);
  }
  const ids = edgeIdsOf(schema);
  const values = new Map<string, CellValue>();
  schema.edges.forEach((edge, index) => {
    const outputs = latest.get(edge.from.nodeId);
    const value =
      outputs !== undefined && Object.hasOwn(outputs, edge.from.port)
        ? outputs[edge.from.port]
        : undefined;
    const id = ids[index];
    if (value !== undefined && id !== undefined) values.set(id, value);
  });
  return values;
};
