// The engine's side of the Web Worker: it keeps the evaluation between changes and recomputes
// only the cells a new workbook changed (and the cells that depend on them). Computed values are
// a layer of their own, never written into the workbook: a value that differs from the stored
// one is "local" (AGENTS.md invariant 18). httpGet blocks never run here: they get their
// recorded sample, or keep the last known value; notify requests are dropped (invariant 17).
import {
  maxDepth,
  maxMillis,
  maxRepeatIterations,
  maxSteps,
  type CellId,
  type CellStyle,
  type CellValue,
  type UtcDateTime,
  type Workbook,
} from '@livetables/contracts';
import {
  initialEvaluationState,
  recomputeWorkbook,
  type CellOutcome,
  type RecomputeEnvironment,
  type WorkbookEvaluationState,
} from '@livetables/engine';
import type { CellRuntime, EvaluationSnapshot, RaisedError, WorkerReply } from './protocol.js';

/** The time sources of a session (the system clock in the worker, fixed ones in tests). */
export interface SessionClock {
  /** The current time, for clock blocks. */
  readonly now: () => UtcDateTime;
  /** Milliseconds from any fixed origin, for the run time budget. */
  readonly millis: () => number;
}

export interface EvaluationSession {
  /**
   * Evaluates the workbook after a change. Returns the new snapshot; nothing when no cell
   * changed since the last one; `rejected` when the workbook has a cycle.
   */
  readonly update: (workbook: Workbook) => WorkerReply | undefined;
}

type ExternalResults = RecomputeEnvironment['external'];

/** Same stored representation (values and styles are plain JSON in a fixed shape). */
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What a recompute depends on in each cell: its value, its schema, and whether it still exists. */
const fingerprints = (workbook: Workbook): Map<CellId, string> => {
  const prints = new Map<CellId, string>();
  for (const table of workbook.tables) {
    const rows = new Set<string>(table.rows.map((row) => row.id));
    const columns = new Set<string>(table.columns.map((column) => column.id));
    for (const cell of table.cells) {
      const present = rows.has(cell.rowId) && columns.has(cell.columnId);
      prints.set(cell.id, JSON.stringify([cell.value, cell.schema ?? null, present]));
    }
  }
  return prints;
};

/** Cells that are new, changed or gone between two fingerprints. */
const changedBetween = (
  before: ReadonlyMap<CellId, string>,
  after: ReadonlyMap<CellId, string>,
): CellId[] => {
  const changed: CellId[] = [];
  for (const [id, print] of after) if (before.get(id) !== print) changed.push(id);
  for (const id of before.keys()) if (!after.has(id)) changed.push(id);
  return changed;
};

/** The recorded samples of every httpGet block, by cell ID and node ID; and the cells with one. */
export const httpGetSamples = (
  workbook: Workbook,
): { readonly external: ExternalResults; readonly server: ReadonlySet<CellId> } => {
  const external: Record<string, Record<string, CellValue>> = {};
  const server = new Set<CellId>();
  for (const table of workbook.tables) {
    for (const cell of table.cells) {
      for (const node of cell.schema?.nodes ?? []) {
        if (node.kind !== 'httpGet') continue;
        server.add(cell.id);
        if (node.config.sample === undefined) continue;
        const results = external[cell.id] ?? {};
        results[node.id] = node.config.sample;
        external[cell.id] = results;
      }
    }
  }
  return { external, server };
};

/** The workbook with the local values in place of the stored ones (they are the last values). */
export const withLocalValues = (
  workbook: Workbook,
  local: ReadonlyMap<string, CellValue>,
): Workbook =>
  local.size === 0
    ? workbook
    : {
        ...workbook,
        tables: workbook.tables.map((table) => ({
          ...table,
          cells: table.cells.map((cell) => {
            const value = local.get(cell.id);
            return value === undefined ? cell : { ...cell, value };
          }),
        })),
      };

const errorCodesOf = (outcome: CellOutcome | undefined): string[] =>
  [...new Set((outcome?.errors ?? []).map((error) => error.code))].sort();

const isEmptyStyle = (style: CellStyle): boolean => Object.keys(style).length === 0;

export const createEvaluationSession = (clock: SessionClock): EvaluationSession => {
  let prints = new Map<CellId, string>();
  let state: WorkbookEvaluationState = initialEvaluationState;
  let generation = 0;
  const outcomes = new Map<CellId, CellOutcome>();
  const local = new Map<CellId, CellValue>();
  const styles = new Map<CellId, CellStyle>();

  const forget = (id: CellId) => {
    outcomes.delete(id);
    local.delete(id);
    styles.delete(id);
  };

  const snapshotOf = (
    workbook: Workbook,
    server: ReadonlySet<CellId>,
    changed: readonly CellId[],
    raised: readonly RaisedError[],
  ): EvaluationSnapshot => {
    const cells: Record<string, CellRuntime> = {};
    for (const table of workbook.tables) {
      for (const cell of table.cells) {
        const outcome = outcomes.get(cell.id);
        const value = local.get(cell.id);
        const style = styles.get(cell.id);
        const runtime: CellRuntime = {
          value: value ?? cell.value,
          live: cell.schema !== undefined,
          local: value !== undefined,
          server: server.has(cell.id),
          pending: outcome?.pending ?? false,
          stale: (outcome?.warnings ?? []).some((warning) => warning.code === 'StaleInput'),
          errorCodes: errorCodesOf(outcome),
          ...(style === undefined ? {} : { style }),
        };
        const shown =
          runtime.live ||
          runtime.local ||
          runtime.server ||
          runtime.pending ||
          runtime.stale ||
          runtime.errorCodes.length > 0 ||
          style !== undefined;
        if (shown) cells[cell.id] = runtime;
      }
    }
    return { generation, cells, changed, raised };
  };

  const update = (workbook: Workbook): WorkerReply | undefined => {
    const nextPrints = fingerprints(workbook);
    const first = generation === 0;
    const changed = changedBetween(prints, nextPrints);
    if (!first && changed.length === 0) return undefined;

    // A changed cell's new stored value replaces whatever was computed for it.
    const before = new Map(changed.map((id) => [id, local.get(id)]));
    for (const id of changed) local.delete(id);
    const { external, server } = httpGetSamples(workbook);
    const result = recomputeWorkbook(withLocalValues(workbook, local), changed, state, {
      external,
      now: clock.now(),
      limits: { maxSteps, maxDepth, maxMillis, maxRepeatIterations, clock: clock.millis },
    });
    if (!result.ok) {
      // Nothing ran: keep the old fingerprints, so the next change recomputes these cells too.
      for (const [id, value] of before) if (value !== undefined) local.set(id, value);
      return { type: 'rejected', error: result.error };
    }

    const stored = new Map<CellId, CellValue>();
    for (const table of workbook.tables) {
      for (const cell of table.cells) {
        stored.set(cell.id, cell.value);
        const restyled = Object.hasOwn(result.styles, cell.id) ? result.styles[cell.id] : undefined;
        if (restyled === undefined) continue;
        if (isEmptyStyle(restyled.style)) styles.delete(cell.id);
        else styles.set(cell.id, restyled.style);
      }
    }

    const raised: RaisedError[] = [];
    for (const id of changed) if (!Object.hasOwn(result.cells, id)) forget(id);
    for (const id of result.order) {
      const outcome = result.cells[id];
      if (outcome === undefined) continue;
      const earlier = errorCodesOf(outcomes.get(id));
      const codes = errorCodesOf(outcome);
      if (codes.length > 0 && !sameJson(codes, earlier)) {
        for (const code of codes) raised.push({ cellId: id, code });
      }
      outcomes.set(id, outcome);
      if (sameJson(outcome.value, stored.get(id))) local.delete(id);
      else local.set(id, outcome.value);
    }

    prints = nextPrints;
    state = result.state;
    generation += 1;
    return {
      type: 'snapshot',
      snapshot: snapshotOf(workbook, server, result.changedCells, raised),
    };
  };

  return { update };
};

/** The worker's clock: the system time. */
export const systemClock: SessionClock = {
  now: () => new Date().toISOString(),
  millis: () => performance.now(),
};
