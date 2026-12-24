// Incremental recompute of a workbook. Only the changed cells and their transitive dependents
// run, in topological order, from the values stored in the workbook (the previous values).
// A cell whose run fails keeps its last good value and effects; cells computed from such a value
// are stale (a warning), not failed. Effects are applied deterministically: sent values when the
// walk reaches their target (all senders come before it), styles in a final phase, into a style
// layer apart from values. Pure, and never throws on a valid workbook.
import {
  CellId,
  type CellSchema,
  type CellValue,
  type Effect,
  type Workbook,
} from '@livetables/contracts';
import { EMPTY } from '../blocks/values.js';
import {
  compareIds,
  directDependencies,
  hasNode,
  transitiveDependents,
} from '../graph/dependency-graph.js';
import { evaluateSchema } from '../schema/evaluate.js';
import { resolveSentValue, resolveStyle, type SourcedEffect } from './effects.js';
import { buildWorkbookGraph, missingPart, type SchemaLinks, type WorkbookGraph } from './graph.js';
import type {
  CellError,
  CellOutcome,
  CellProblem,
  CellWarning,
  RecomputeEnvironment,
  RecomputeResult,
  StyleOutcome,
  WorkbookEvaluationState,
  WorkbookExternalRequest,
} from './types.js';

/** The state before the first recompute. */
export const initialEvaluationState: WorkbookEvaluationState = Object.freeze({
  effects: Object.freeze({}),
  problems: Object.freeze({}),
});

const NO_LINKS: SchemaLinks = { reads: [], effects: [] };

/** Same stored representation (values and styles are plain JSON in a fixed shape). */
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A state record as a map by cell ID; keys that are not cell IDs are dropped. */
const byCell = <T>(record: Readonly<Record<string, T>>): Map<CellId, T> => {
  const map = new Map<CellId, T>();
  for (const [key, value] of Object.entries(record)) {
    const id = CellId.safeParse(key);
    if (id.success) map.set(id.data, value);
  }
  return map;
};

const effectKey = (kind: string, nodeId: string, target: string): string =>
  `${kind}\u0000${nodeId}\u0000${target}`;

/**
 * The cells a recompute visits: the changed cells and their transitive dependents (by value
 * edges), in topological order. Deleted cells are included; they compute nothing.
 */
export const visitOrder = (workbook: WorkbookGraph, changed: readonly CellId[]): CellId[] => {
  const { valueGraph, order } = workbook;
  const changedSet = new Set(changed);
  const inGraph = [...changedSet].filter((id) => hasNode(valueGraph, id));
  const touched = new Set<CellId>([...changedSet, ...transitiveDependents(valueGraph, inGraph)]);
  // Changed cells outside the graph depend on nothing and nothing depends on them.
  const outside = [...changedSet].filter((id) => !hasNode(valueGraph, id)).sort(compareIds);
  return [...outside, ...order.filter((id) => touched.has(id))];
};

type RunOutcome =
  | { readonly kind: 'done'; readonly value: CellValue }
  | { readonly kind: 'failed' }
  | { readonly kind: 'pending' };

class Recompute {
  readonly effects: Map<CellId, readonly Effect[]>;
  readonly problems: Map<CellId, CellProblem>;
  /** Values decided in this recompute. */
  readonly values = new Map<CellId, CellValue>();
  readonly outcomes = new Map<CellId, CellOutcome>();
  readonly order: CellId[] = [];
  readonly requests: WorkbookExternalRequest[] = [];
  readonly changedCells = new Set<CellId>();
  /** Cells whose effect styles must be resolved again in the final phase. */
  readonly styleTargets = new Set<CellId>();

  constructor(
    readonly workbook: WorkbookGraph,
    readonly previous: WorkbookEvaluationState,
    readonly environment: RecomputeEnvironment,
  ) {
    this.effects = byCell(previous.effects);
    this.problems = byCell(previous.problems);
  }

  run(changed: readonly CellId[]): RecomputeResult {
    for (const id of visitOrder(this.workbook, changed)) this.visit(id);

    const styles = this.finalPhase();
    return {
      ok: true,
      order: this.order,
      cells: Object.fromEntries(this.outcomes),
      styles: Object.fromEntries(styles),
      changedCells: [...this.changedCells].sort(compareIds),
      externalRequests: this.requests,
      state: {
        effects: Object.fromEntries(this.effects),
        problems: Object.fromEntries(this.problems),
      },
    };
  }

  /** Current value of a cell: decided in this recompute, else stored in the workbook. */
  valueOf(id: CellId): CellValue {
    return this.values.get(id) ?? this.workbook.cells.get(id)?.cell.value ?? EMPTY;
  }

  setEffects(id: CellId, effects: readonly Effect[]): void {
    if (effects.length === 0) this.effects.delete(id);
    else this.effects.set(id, effects);
    for (const effect of effects)
      if (effect.kind === 'setStyle') this.styleTargets.add(effect.target);
  }

  visit(id: CellId): void {
    const entry = this.workbook.cells.get(id);
    // Targets of the cell's earlier effects need their styles resolved again.
    for (const effect of this.effects.get(id) ?? []) {
      if (effect.kind === 'setStyle') this.styleTargets.add(effect.target);
    }
    if (entry === undefined || missingPart(entry) !== undefined) {
      // Deleted: it has no value to compute and its effects end.
      this.effects.delete(id);
      this.problems.delete(id);
      return;
    }
    this.order.push(id);

    const stored = entry.cell.value;
    const { schema } = entry.cell;
    const errors: CellError[] = [];
    const warnings: CellWarning[] = [];
    let value = stored;
    let outcome: RunOutcome;
    if (schema === undefined) {
      this.effects.delete(id);
      const sent = this.sentValue(id);
      if (sent !== undefined) {
        value = sent.value;
        if (sent.warning !== undefined) warnings.push(sent.warning);
      }
      outcome = { kind: 'done', value };
    } else {
      outcome = this.runSchema(id, schema, errors);
      if (outcome.kind === 'done') value = outcome.value;
    }

    const staleSources = this.valueSources(id, schema !== undefined).filter((source) =>
      this.problems.has(source),
    );
    if (staleSources.length > 0) warnings.unshift({ code: 'StaleInput', sources: staleSources });
    if (outcome.kind === 'failed') this.problems.set(id, 'errored');
    else if (outcome.kind === 'done') {
      if (staleSources.length > 0) this.problems.set(id, 'stale');
      else this.problems.delete(id);
    }

    this.values.set(id, value);
    if (!sameJson(value, stored)) this.changedCells.add(id);
    this.outcomes.set(id, { value, errors, warnings, pending: outcome.kind === 'pending' });
  }

  /** Cells whose value this cell's value is computed from: what it reads, or who sends to it. */
  valueSources(id: CellId, hasSchema: boolean): readonly CellId[] {
    if (hasSchema) {
      const reads = (this.workbook.links.get(id) ?? NO_LINKS).reads.map((read) => read.ref.id);
      return [...new Set(reads)].sort(compareIds);
    }
    // A cell without a schema reads nothing: its value graph dependencies are its senders.
    const { valueGraph } = this.workbook;
    return hasNode(valueGraph, id) ? directDependencies(valueGraph, id) : [];
  }

  /** The winning sendToCell value for a cell without a schema; every sender came before it. */
  sentValue(id: CellId): ReturnType<typeof resolveSentValue> {
    const { valueGraph } = this.workbook;
    if (!hasNode(valueGraph, id)) return undefined;
    const candidates: SourcedEffect[] = [];
    for (const source of directDependencies(valueGraph, id)) {
      for (const effect of this.effects.get(source) ?? []) {
        if (effect.target === id) candidates.push({ cellId: source, effect });
      }
    }
    return resolveSentValue(candidates);
  }

  /** References that no longer resolve, and value effects aimed at cells with a schema. */
  referenceErrors(links: SchemaLinks): CellError[] {
    const { cells } = this.workbook;
    const errors: CellError[] = [];
    for (const { nodeId, ref } of links.reads) {
      const missing = missingPart(cells.get(ref.id));
      if (missing !== undefined) errors.push({ code: 'BrokenReference', nodeId, ref, missing });
    }
    for (const { nodeId, kind, target } of links.effects) {
      const entry = cells.get(target.id);
      const missing = missingPart(entry);
      if (missing !== undefined) {
        errors.push({ code: 'BrokenReference', nodeId, ref: target, missing });
      } else if (kind === 'sendToCell' && entry?.cell.schema !== undefined) {
        errors.push({
          code: 'InvalidEffectTarget',
          nodeId,
          target: target.id,
          reason: 'targetHasSchema',
        });
      }
    }
    return errors;
  }

  /** Last good effects: those whose node still exists with the same, existing target. */
  keepLastGoodEffects(id: CellId, links: SchemaLinks): void {
    const declared = new Set(
      links.effects.map((effect) => effectKey(effect.kind, effect.nodeId, effect.target.id)),
    );
    const kept = (this.effects.get(id) ?? []).filter(
      (effect) =>
        declared.has(effectKey(effect.kind, effect.sourceNodeId, effect.target)) &&
        missingPart(this.workbook.cells.get(effect.target)) === undefined,
    );
    this.setEffects(id, kept);
  }

  runSchema(id: CellId, schema: CellSchema, errors: CellError[]): RunOutcome {
    const links = this.workbook.links.get(id) ?? NO_LINKS;
    errors.push(...this.referenceErrors(links));
    if (errors.length > 0) {
      this.keepLastGoodEffects(id, links);
      return { kind: 'failed' };
    }

    // fromEntries defines own properties, so IDs like "__proto__" stay plain keys.
    const cells = Object.fromEntries(links.reads.map(({ ref }) => [ref.id, this.valueOf(ref.id)]));
    const { external, now, limits } = this.environment;
    const results = Object.hasOwn(external, id) ? (external[id] ?? {}) : {};
    const result = evaluateSchema(
      schema,
      { cells, now, blocks: this.workbook.blocks },
      results,
      limits,
    );
    const tagged = result.externalRequests.map((request) => ({ ...request, cellId: id }));

    if (result.errors.length > 0) {
      errors.push(...result.errors);
      this.keepLastGoodEffects(id, links);
      return { kind: 'failed' };
    }
    const fetches = tagged.filter((request) => request.kind === 'httpGet');
    if (fetches.length > 0) {
      // Incomplete until the host supplies the results: commit nothing else yet.
      this.requests.push(...fetches);
      this.keepLastGoodEffects(id, links);
      return { kind: 'pending' };
    }
    this.requests.push(...tagged);
    this.setEffects(id, result.effects);
    return { kind: 'done', value: result.value };
  }

  /** Final phase: resolve the style layer of every cell whose style effects may have changed. */
  finalPhase(): Map<CellId, StyleOutcome> {
    const { cells } = this.workbook;
    const targets = [...this.styleTargets]
      .filter((id) => missingPart(cells.get(id)) === undefined)
      .sort(compareIds);
    const styles = new Map<CellId, StyleOutcome>();
    if (targets.length === 0) return styles;

    const wanted = new Set(targets);
    const before = styleIndex(byCell(this.previous.effects), wanted);
    const after = styleIndex(this.effects, wanted);
    for (const id of targets) {
      const next = resolveStyle(after.get(id) ?? []);
      const earlier = resolveStyle(before.get(id) ?? []);
      if (!sameJson(next.style, earlier.style)) this.changedCells.add(id);
      styles.set(id, next);
    }
    return styles;
  }
}

/** setStyle effects aimed at the wanted cells, by target. */
const styleIndex = (
  effects: ReadonlyMap<CellId, readonly Effect[]>,
  wanted: ReadonlySet<CellId>,
): Map<CellId, SourcedEffect[]> => {
  const index = new Map<CellId, SourcedEffect[]>();
  for (const [cellId, list] of effects) {
    for (const effect of list) {
      if (effect.kind !== 'setStyle' || !wanted.has(effect.target)) continue;
      const bucket = index.get(effect.target) ?? [];
      bucket.push({ cellId, effect });
      index.set(effect.target, bucket);
    }
  }
  return index;
};

/**
 * Recomputes the cells affected by a change.
 * - `workbook`: the workbook after the change; its stored cell values are the previous values.
 * - `changed`: cells whose value or schema changed, that were deleted (with a row or column, or
 *   alone), or that should run again (e.g. with new httpGet results in `environment.external`).
 * - `previous`: the `state` of the previous recompute (`initialEvaluationState` at first).
 * Rejects the change, running nothing, when the workbook's graph has a cycle.
 */
export const recomputeWorkbook = (
  workbook: Workbook,
  changed: readonly CellId[],
  previous: WorkbookEvaluationState,
  environment: RecomputeEnvironment,
): RecomputeResult => {
  const built = buildWorkbookGraph(workbook);
  if (!built.ok) return { ok: false, error: built.error };
  return new Recompute(built.graph, previous, environment).run(changed);
};
