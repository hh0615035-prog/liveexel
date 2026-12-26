// The server's side of a workbook change: applies Operations with the engine, validates the
// result (the Workbook contract, dependency cycles, the limits in limits.ts) and recomputes the
// affected cells. The server is the authority for cell values (AGENTS.md invariant 18): the
// values it computes are written into the workbook as setCellValue operations (invariant 16),
// then stored. Pure apart from the injected clock and ID source.
import {
  OperationId,
  Workbook,
  type Change,
  maxCellsWithSchemaPerWorkbook,
  maxDepth,
  maxMillis,
  maxRepeatIterations,
  maxSteps,
  maxWorkbookBytes,
  newId,
  type Cell,
  type CellId,
  type IdGenerator,
  type Operation,
  type TableId,
  type WorkbookOperationsResult,
} from '@livetables/contracts';
import {
  applyOperation,
  changedCellsOf,
  compareIds,
  initialEvaluationState,
  overlayDraft,
  recomputeWorkbook,
  type OperationError,
  type WorkbookGraphError,
} from '@livetables/engine';

export interface ComputeDeps {
  /** Clock, epoch milliseconds: the time of clock blocks and of the run time budget. */
  readonly now: () => number;
  /** IDs of the setCellValue operations that store computed values. */
  readonly generateId: IdGenerator;
}

/** A limit from limits.ts that a workbook can break as a whole. */
export type WorkbookLimit = 'maxWorkbookBytes' | 'maxCellsWithSchemaPerWorkbook';

/** Why a change, or a new workbook, is refused. Nothing is stored then. */
export type WorkbookProblem =
  /** Operation `index` of the batch was rejected by applyOperation. */
  | { readonly kind: 'operation'; readonly index: number; readonly error: OperationError }
  /** The dependency graph has a cycle (with its exact path) or lists a cell twice. */
  | { readonly kind: 'graph'; readonly error: WorkbookGraphError }
  /** The result does not match the Workbook contract. */
  | { readonly kind: 'schema' }
  | { readonly kind: 'limit'; readonly limit: WorkbookLimit; readonly max: number };

/** What the recompute reported about cells: the response data besides the revision. */
export type CellReport = Omit<WorkbookOperationsResult, 'revision'>;

/** What the recompute found about one recomputed live cell (a cell with a schema). */
export interface LiveCellRun {
  readonly tableId: TableId;
  readonly cellId: CellId;
  /**
   * Its error codes, sorted (empty: it computed). Absent for a pending cell: it keeps the errors
   * of its last run by the worker until the worker runs it again.
   */
  readonly errors?: readonly string[];
  /**
   * The worker should run it: it waits for an external result (httpGet), or its notify block asks
   * for a notification (P38: only the worker records notifications and sends emails).
   */
  readonly requestRun: boolean;
}

export type ComputeResult =
  | {
      readonly ok: true;
      /** The workbook with the server's values; its revision is unchanged. */
      readonly workbook: Workbook;
      readonly report: CellReport;
      /** Every recomputed live cell, sorted by cell ID. */
      readonly runs: readonly LiveCellRun[];
    }
  | { readonly ok: false; readonly problem: WorkbookProblem };

/** Error code added to a cell whose computed value could not be stored (a covered merged cell). */
export const VALUE_NOT_STORED = 'ValueNotStored';

const encoder = new TextEncoder();

/** Size of the workbook as JSON, in bytes (UTF-8). */
export const workbookBytes = (workbook: Workbook): number =>
  encoder.encode(JSON.stringify(workbook)).length;

/** The first workbook-wide limit the workbook breaks, or null. */
export const limitProblem = (workbook: Workbook): WorkbookProblem | null => {
  let withSchema = 0;
  for (const table of workbook.tables) {
    for (const cell of table.cells) if (cell.schema !== undefined) withSchema += 1;
  }
  if (withSchema > maxCellsWithSchemaPerWorkbook) {
    return {
      kind: 'limit',
      limit: 'maxCellsWithSchemaPerWorkbook',
      max: maxCellsWithSchemaPerWorkbook,
    };
  }
  if (workbookBytes(workbook) > maxWorkbookBytes) {
    return { kind: 'limit', limit: 'maxWorkbookBytes', max: maxWorkbookBytes };
  }
  return null;
};

/** Every cell of the workbook with its table, by cell ID. */
const cellsById = (workbook: Workbook): Map<CellId, { tableId: TableId; cell: Cell }> => {
  const cells = new Map<CellId, { tableId: TableId; cell: Cell }>();
  for (const table of workbook.tables) {
    for (const cell of table.cells) cells.set(cell.id, { tableId: table.id, cell });
  }
  return cells;
};

/** Same stored representation (values are plain JSON in a fixed shape). */
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Recomputes `changed` and their dependents, stores each new value with a setCellValue
 * operation, and checks the limits of the result. The server keeps no evaluation state between
 * requests: each recompute starts from `initialEvaluationState` and the stored values, which are
 * the last good values. httpGet blocks get no result here (outbound requests are not part of
 * this step), so their cells stay pending with their last good value. Notify blocks only produce
 * requests: a cell that asks for a notification gets a worker run (same rule as a pending cell),
 * unless `notifyRuns` is false (a new or imported workbook notifies nobody).
 */
export const recomputeAndStore = (
  workbook: Workbook,
  changed: readonly CellId[],
  deps: ComputeDeps,
  notifyRuns = true,
): ComputeResult => {
  const at = new Date(deps.now()).toISOString();
  const result = recomputeWorkbook(workbook, changed, initialEvaluationState, {
    external: {},
    now: at,
    limits: { maxSteps, maxDepth, maxMillis, maxRepeatIterations, clock: deps.now },
  });
  if (!result.ok) return { ok: false, problem: { kind: 'graph', error: result.error } };

  const notifying = new Set(
    notifyRuns
      ? result.externalRequests.filter((r) => r.kind === 'notify').map((r) => r.cellId)
      : [],
  );
  let next = workbook;
  const stored = cellsById(workbook);
  const errors: CellReport['errors'][number][] = [];
  const pending: CellId[] = [];
  const runs: LiveCellRun[] = [];
  const directlyChanged = new Set(changed);
  for (const id of result.order) {
    const outcome = Object.hasOwn(result.cells, id) ? result.cells[id] : undefined;
    const place = stored.get(id);
    if (outcome === undefined || place === undefined) continue;
    const codes: string[] = [...new Set(outcome.errors.map((error) => error.code))].sort();
    if (outcome.pending) pending.push(id);
    if (!sameJson(place.cell.value, outcome.value)) {
      const operation: Operation = {
        id: newId(OperationId, deps.generateId),
        at,
        kind: 'setCellValue',
        cell: {
          tableId: place.tableId,
          cellId: id,
          rowId: place.cell.rowId,
          columnId: place.cell.columnId,
        },
        presence: 'existing',
        from: place.cell.value,
        to: outcome.value,
      };
      const applied = applyOperation(next, operation);
      if (applied.ok) next = applied.workbook;
      else codes.push(VALUE_NOT_STORED);
    }
    if (codes.length > 0) errors.push({ cellId: id, codes });
    if (place.cell.schema !== undefined) {
      // A pending cell runs when the change was its own or it follows its dependencies.
      const follows =
        directlyChanged.has(id) || place.cell.settings?.triggerOnDependencyChange !== false;
      runs.push(
        outcome.pending
          ? { tableId: place.tableId, cellId: id, requestRun: follows }
          : {
              tableId: place.tableId,
              cellId: id,
              errors: codes,
              requestRun: follows && codes.length === 0 && notifying.has(id),
            },
      );
    }
  }

  const limit = limitProblem(next);
  if (limit !== null) return { ok: false, problem: limit };

  const final = cellsById(next);
  const touched = [...new Set([...changed, ...result.order])].sort(compareIds);
  const values: CellReport['values'][number][] = [];
  for (const id of touched) {
    const place = final.get(id);
    if (place !== undefined) values.push({ cellId: id, value: place.cell.value });
  }
  errors.sort((a, b) => compareIds(a.cellId, b.cellId));
  return {
    ok: true,
    workbook: next,
    report: { values, errors, pending: pending.sort(compareIds) },
    runs: runs.sort((a, b) => compareIds(a.cellId, b.cellId)),
  };
};

/**
 * Applies a batch of operations in order, all or nothing, then validates the result and
 * recomputes the cells the operations changed (and their dependents).
 */
export const applyBatch = (
  workbook: Workbook,
  operations: readonly Operation[],
  deps: ComputeDeps,
): ComputeResult => {
  let current = workbook;
  const changed = new Set<CellId>();
  for (const [index, operation] of operations.entries()) {
    const applied = applyOperation(current, operation);
    if (!applied.ok)
      return { ok: false, problem: { kind: 'operation', index, error: applied.error } };
    current = applied.workbook;
    for (const id of changedCellsOf(operation)) changed.add(id);
  }
  const parsed = Workbook.safeParse(current);
  if (!parsed.success) return { ok: false, problem: { kind: 'schema' } };
  const tooBig = limitProblem(parsed.data);
  if (tooBig !== null) return { ok: false, problem: tooBig };
  return recomputeAndStore(parsed.data, [...changed].sort(compareIds), deps);
};

/** A member's view of a workbook: main with their open draft applied (P41). */
export interface DraftView {
  /** Main with the draft's Changes applied and the changed cells recomputed; main's revision. */
  readonly workbook: Workbook;
  /** Operations of Changes that no longer apply to main, left out of the view. */
  readonly skipped: readonly OperationId[];
}

/**
 * Builds a draft author's view: main with the draft's Changes applied in order (overlayDraft),
 * the cells they changed and their dependents recomputed, as when the author made them. Nothing
 * is stored: a draft keeps only its operations. The recompute requests no worker runs.
 */
export const draftView = (
  main: Workbook,
  changes: readonly Pick<Change, 'operation'>[],
  deps: ComputeDeps,
): DraftView => {
  const settle = (workbook: Workbook, changed: readonly CellId[]): Workbook => {
    const result = recomputeAndStore(workbook, [...changed].sort(compareIds), deps, false);
    return result.ok ? result.workbook : workbook;
  };
  const overlay = overlayDraft(main, changes, { settle });
  const settled =
    overlay.unsettled.length === 0 ? overlay.workbook : settle(overlay.workbook, overlay.unsettled);
  return {
    workbook: { ...settled, revision: main.revision },
    skipped: overlay.skipped.map((skip) => skip.operation.id),
  };
};

/**
 * Prepares a new (created or imported) workbook: validates it and computes every cell, so the
 * stored values are the server's from the start.
 */
export const prepareNewWorkbook = (workbook: Workbook, deps: ComputeDeps): ComputeResult => {
  const parsed = Workbook.safeParse(workbook);
  if (!parsed.success) return { ok: false, problem: { kind: 'schema' } };
  const tooBig = limitProblem(parsed.data);
  if (tooBig !== null) return { ok: false, problem: tooBig };
  const every = parsed.data.tables.flatMap((table) => table.cells.map((cell) => cell.id));
  return recomputeAndStore(parsed.data, [...new Set(every)].sort(compareIds), deps, false);
};
