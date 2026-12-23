// Running a draft: the engine's dry run of applying the draft schema, against the values the page
// shows now (the worker's computed values over the stored ones). Nothing is applied or stored:
// the result is a preview of the edited cell's value and of the other cells it would change.
import {
  maxDepth,
  maxMillis,
  maxRepeatIterations,
  maxSteps,
  type CellId,
  type CellSchema,
  type CellValue,
  type UtcDateTime,
  type Workbook,
} from '@livetables/contracts';
import {
  applyOperation,
  dryRun,
  initialEvaluationState,
  recomputeWorkbook,
  type CellOutcome,
  type RecomputeEnvironment,
  type RecomputeResult,
} from '@livetables/engine';
import type { CellPosition } from '../canvas/flow.js';
import type { OperationMaker } from '../table/commands.js';
import { httpGetSamples, withLocalValues } from '../evaluation/session.js';
import { identitySource } from '../workbook/identity.js';
import { applyPlan, siteOf } from './apply.js';
import { storedFormOf } from './graph.js';

/** IDs for the operation that is only analyzed or run (never dispatched) while editing. */
export const PREVIEW_MAKER: OperationMaker = {
  identity: identitySource(
    () => 'schema-preview',
    () => new Date(0),
  ),
  newId: () => 'schema-preview-cell',
};

/** What a run needs from the host: the time for clock blocks, and the run time budget's clock. */
export interface RunClock {
  readonly now: UtcDateTime;
  readonly millis: () => number;
}

/** Another cell the run would change, and its value after the change. */
export interface ChangedCell {
  readonly cellId: CellId;
  readonly value: CellValue;
}

export type RunOutcome =
  | {
      readonly kind: 'result';
      /** The edited cell's value after the run (its last value when the run failed). */
      readonly value: CellValue;
      /** Error codes of the run, each once, sorted. */
      readonly errors: readonly string[];
      /** Web requests are still missing (they have no recorded sample). */
      readonly pending: boolean;
      readonly others: readonly ChangedCell[];
    }
  /** The draft has no blocks: there is nothing to run. */
  | { readonly kind: 'nothing' }
  /** The cell's table, row or column is gone. */
  | { readonly kind: 'gone' }
  /** The cells would depend on each other in a loop: the engine refuses to run. */
  | { readonly kind: 'cycle' }
  /** The change itself is not valid for this workbook. */
  | { readonly kind: 'rejected' };

type Recomputed = Extract<RecomputeResult, { ok: true }>;

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const valuesOf = (workbook: Workbook): Map<string, CellValue> =>
  new Map(workbook.tables.flatMap((table) => table.cells.map((cell) => [cell.id, cell.value])));

const outcomeOf = (
  recompute: Recomputed,
  cellId: string,
  before: ReadonlyMap<string, CellValue>,
): RunOutcome => {
  const own: CellOutcome | undefined = recompute.cells[cellId];
  const others = recompute.order.flatMap((id): ChangedCell[] => {
    const outcome = recompute.cells[id];
    if (id === cellId || outcome === undefined) return [];
    return sameJson(outcome.value, before.get(id)) ? [] : [{ cellId: id, value: outcome.value }];
  });
  return {
    kind: 'result',
    value: own?.value ?? { type: 'empty' },
    errors: [...new Set((own?.errors ?? []).map((error) => error.code))].sort(),
    pending: own?.pending ?? false,
    others,
  };
};

/**
 * Runs the draft schema of the cell at `position` as if it were applied. `local` holds the values
 * the page computed (they replace stored ones, as in the worker). Pure apart from the clock.
 */
export const runDraft = (
  workbook: Workbook,
  position: CellPosition,
  schema: CellSchema,
  local: ReadonlyMap<string, CellValue>,
  clock: RunClock,
): RunOutcome => {
  const site = siteOf(workbook, position);
  if (site === undefined) return { kind: 'gone' };
  if (storedFormOf(schema) === null) return { kind: 'nothing' };
  const base = withLocalValues(workbook, local);
  const before = valuesOf(base);
  const environment = (book: Workbook): RecomputeEnvironment => ({
    external: httpGetSamples(book).external,
    now: clock.now,
    limits: { maxSteps, maxDepth, maxMillis, maxRepeatIterations, clock: clock.millis },
  });

  const plan = applyPlan(base, position, schema, PREVIEW_MAKER);
  if (plan.kind === 'gone') return { kind: 'gone' };
  if (plan.kind === 'unchanged') {
    // The draft is the stored schema: run the cell as it is.
    const cellId = site.cell?.id;
    if (cellId === undefined) return { kind: 'nothing' };
    const result = recomputeWorkbook(base, [cellId], initialEvaluationState, environment(base));
    return result.ok ? outcomeOf(result, cellId, before) : { kind: 'cycle' };
  }
  const applied = applyOperation(base, plan.operation);
  if (!applied.ok) return { kind: 'rejected' };
  const result = dryRun(base, plan.operation, {
    state: initialEvaluationState,
    environment: environment(applied.workbook),
  });
  if (!result.ok)
    return result.error.code === 'CycleDetected' ? { kind: 'cycle' } : { kind: 'rejected' };
  // A new cell gets the preview maker's ID.
  return outcomeOf(result.recompute, site.cell?.id ?? PREVIEW_MAKER.newId(), before);
};
