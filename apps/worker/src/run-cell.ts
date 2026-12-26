// One run of one live cell by the worker:
// 1. collectExternalRequests gives the httpGet requests the schema needs with the current values;
// 2. they are performed (through the request pool and the proxy), and evaluateSchema runs with
//    the results; a run can reveal further requests (a URL built from an earlier response), so
//    this repeats until no new request appears;
// 3. the workbook-level engine then recomputes the cell with those results and its dependents,
//    and every new value is written into the workbook with a setCellValue operation (AGENTS.md
//    invariant 16).
// A failed request (upstream error or a limit) or a failed evaluation changes no value: the cell
// keeps its last good value and records the error codes. A value that came from an external API
// and changed by less than the cell's change threshold (changeThresholdPercent, by default
// defaultChangeThresholdPercent) is not published: the cell keeps its value and no dependent is
// recomputed, and no notification is asked for. A paused cell does not run. Only httpGet
// requests are performed here; the notify requests of the cells that computed are returned for
// the job to record (P38). Pure apart from the injected fetch, clock and IDs.
import {
  OperationId,
  defaultChangeThresholdPercent,
  maxDepth,
  maxMillis,
  maxNodesPerSchema,
  maxRepeatIterations,
  maxSteps,
  newId,
  type Cell,
  type CellId,
  type CellValue,
  type IdGenerator,
  type Operation,
  type TableId,
  type Workbook,
} from '@livetables/contracts';
import {
  applyOperation,
  collectExternalRequests,
  evaluateSchema,
  initialEvaluationState,
  isSignificantChange,
  linksOf,
  recomputeWorkbook,
  type EvaluationLimits,
  type ExternalRequest,
  type SchemaInputs,
  type WorkbookExternalRequest,
} from '@livetables/engine';
import type { CellRunUpdate } from '@livetables/server-core';
import { atClockPrecision } from './clock.js';
import type { FetchOutcome, HttpGetRequest } from './request-pool.js';

export interface RunCellDeps {
  /** Performs one httpGet request (pooled and through the proxy). */
  readonly fetch: (request: HttpGetRequest) => Promise<FetchOutcome>;
  /** Epoch milliseconds: the run's time, and the clock of the evaluation time budget. */
  readonly now: () => number;
  /** IDs of the setCellValue operations that store new values. */
  readonly generateId: IdGenerator;
}

/** A notification a cell of the run asks for (a notify block that ran). */
export interface CellNotifyRequest {
  readonly cellId: CellId;
  readonly channel: 'inApp' | 'email';
  readonly message: string;
  /** Member IDs (user IDs), as written in the block: not checked yet. */
  readonly recipients: readonly string[];
}

export type CellRunResult =
  /** The cell no longer exists, or has no schema: nothing to run. */
  | { readonly status: 'gone' }
  /** The cell is paused: it keeps its value and does not run. */
  | { readonly status: 'paused' }
  | {
      readonly status: 'ran';
      /** The workbook with the new values (the same object when no value changed). */
      readonly workbook: Workbook;
      /** The run state of the cell and of every recomputed live cell. */
      readonly updates: readonly CellRunUpdate[];
      /** The error codes of the cell's run, sorted (empty: it computed). */
      readonly errors: readonly string[];
      /** Its external source failed (counts towards "unavailable"). */
      readonly sourceFailed: boolean;
      /** Notifications asked for by the cell and its recomputed dependents that computed. */
      readonly notifications: readonly CellNotifyRequest[];
    };

/** Error code added to a cell whose computed value could not be stored (a covered merged cell). */
export const VALUE_NOT_STORED = 'ValueNotStored';

const EMPTY: CellValue = { type: 'empty' };

const isHttpGet = (request: ExternalRequest): request is HttpGetRequest =>
  request.kind === 'httpGet';

const notifyRequestOf = (request: WorkbookExternalRequest): CellNotifyRequest[] =>
  request.kind === 'notify'
    ? [
        {
          cellId: request.cellId,
          channel: request.channel,
          message: request.message,
          recipients: request.recipients,
        },
      ]
    : [];

const sortedCodes = (codes: readonly string[]): string[] => [...new Set(codes)].sort();

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

interface Place {
  readonly tableId: TableId;
  readonly cell: Cell;
}

const placesOf = (workbook: Workbook): Map<CellId, Place> => {
  const places = new Map<CellId, Place>();
  for (const table of workbook.tables) {
    for (const cell of table.cells) places.set(cell.id, { tableId: table.id, cell });
  }
  return places;
};

/**
 * The results of the cell's httpGet nodes, by node ID, or why there are none. Each round
 * performs only requests not answered yet, so the loop ends after at most one round per node.
 */
const fetchExternal = async (
  schemaInputs: SchemaInputs,
  place: Place,
  limits: EvaluationLimits,
  deps: RunCellDeps,
): Promise<
  | { readonly ok: true; readonly external: Readonly<Record<string, CellValue>> }
  | { readonly ok: false; readonly errors: string[]; readonly sourceFailed: boolean }
> => {
  const { schema } = place.cell;
  if (schema === undefined) return { ok: true, external: {} };
  const external: Record<string, CellValue> = {};
  let requests = collectExternalRequests(schema, schemaInputs).filter(isHttpGet);
  for (let round = 0; round <= maxNodesPerSchema; round += 1) {
    const fresh = requests.filter((request) => !Object.hasOwn(external, request.nodeId));
    if (fresh.length === 0) return { ok: true, external };
    const outcomes = await Promise.all(fresh.map((request) => deps.fetch(request)));
    const failed = outcomes.flatMap((outcome) => (outcome.ok ? [] : [outcome.code]));
    if (failed.length > 0) return { ok: false, errors: sortedCodes(failed), sourceFailed: true };
    for (const [index, request] of fresh.entries()) {
      const outcome = outcomes[index];
      if (outcome?.ok === true) external[request.nodeId] = outcome.value;
    }
    const result = evaluateSchema(schema, schemaInputs, external, limits);
    if (result.errors.length > 0) {
      return {
        ok: false,
        errors: sortedCodes(result.errors.map((error) => error.code)),
        sourceFailed: false,
      };
    }
    requests = result.externalRequests.filter(isHttpGet);
  }
  return { ok: false, errors: ['BUDGET_EXCEEDED'], sourceFailed: false };
};

/** Runs the live cell `cellId` of `workbook` (see the file comment). */
export const runCell = async (
  workbook: Workbook,
  cellId: CellId,
  deps: RunCellDeps,
): Promise<CellRunResult> => {
  const places = placesOf(workbook);
  const place = places.get(cellId);
  const schema = place?.cell.schema;
  if (place === undefined || schema === undefined) return { status: 'gone' };
  if (place.cell.settings?.paused === true) return { status: 'paused' };

  const ranAt = new Date(deps.now());
  const now = atClockPrecision(ranAt.getTime()).toISOString();
  const limits: EvaluationLimits = {
    maxSteps,
    maxDepth,
    maxMillis,
    maxRepeatIterations,
    clock: deps.now,
  };
  const cells = Object.fromEntries(
    linksOf(schema).reads.map(({ ref }) => [ref.id, places.get(ref.id)?.cell.value ?? EMPTY]),
  );
  const schemaInputs: SchemaInputs = { cells, now, blocks: workbook.customBlocks ?? [] };

  const failedRun = (errors: string[], sourceFailed: boolean): CellRunResult => ({
    status: 'ran',
    workbook,
    updates: [{ tableId: place.tableId, cellId, errors, run: { at: ranAt, sourceFailed } }],
    errors,
    sourceFailed,
    notifications: [],
  });

  const fetched = await fetchExternal(schemaInputs, place, limits, deps);
  if (!fetched.ok) return failedRun(fetched.errors, fetched.sourceFailed);

  const result = recomputeWorkbook(workbook, [cellId], initialEvaluationState, {
    external: { [cellId]: fetched.external },
    now,
    limits,
  });
  if (!result.ok) return failedRun([result.error.code], false);

  // The change threshold: a small change of a value from an external API is not published.
  const own = Object.hasOwn(result.cells, cellId) ? result.cells[cellId] : undefined;
  const fromApi = Object.keys(fetched.external).length > 0;
  if (fromApi && own !== undefined && own.errors.length === 0 && !own.pending) {
    const threshold = place.cell.settings?.changeThresholdPercent ?? defaultChangeThresholdPercent;
    if (!isSignificantChange(place.cell.value, own.value, threshold)) {
      return {
        status: 'ran',
        workbook,
        updates: [
          { tableId: place.tableId, cellId, errors: [], run: { at: ranAt, sourceFailed: false } },
        ],
        errors: [],
        sourceFailed: false,
        notifications: [],
      };
    }
  }

  let next = workbook;
  const updates: CellRunUpdate[] = [];
  let ownErrors: string[] = [];
  /** Cells whose value could not be stored ask for no notification. */
  const unstored = new Set<CellId>();
  for (const id of result.order) {
    const outcome = Object.hasOwn(result.cells, id) ? result.cells[id] : undefined;
    const target = places.get(id);
    if (outcome === undefined || target === undefined) continue;
    const codes: string[] = outcome.errors.map((error) => error.code);
    if (!sameJson(target.cell.value, outcome.value)) {
      const operation: Operation = {
        id: newId(OperationId, deps.generateId),
        at: ranAt.toISOString(),
        kind: 'setCellValue',
        cell: {
          tableId: target.tableId,
          cellId: id,
          rowId: target.cell.rowId,
          columnId: target.cell.columnId,
        },
        presence: 'existing',
        from: target.cell.value,
        to: outcome.value,
      };
      const applied = applyOperationSafely(next, operation);
      if (applied === null) {
        codes.push(VALUE_NOT_STORED);
        unstored.add(id);
      } else next = applied;
    }
    if (target.cell.schema === undefined) continue;
    const errors = sortedCodes(codes);
    if (id === cellId) {
      ownErrors = errors;
      updates.push({
        tableId: target.tableId,
        cellId: id,
        errors,
        run: { at: ranAt, sourceFailed: false },
        ...(outcome.pending ? { requestRun: true } : {}),
      });
    } else if (outcome.pending) {
      // A dependent httpGet cell needs its own run with the new inputs, if it follows them.
      updates.push({
        tableId: target.tableId,
        cellId: id,
        requestRun: target.cell.settings?.triggerOnDependencyChange !== false,
      });
    } else {
      updates.push({ tableId: target.tableId, cellId: id, errors });
    }
  }
  const notifications = result.externalRequests
    .flatMap(notifyRequestOf)
    .filter((request) => !unstored.has(request.cellId));
  return {
    status: 'ran',
    workbook: next,
    updates,
    errors: ownErrors,
    sourceFailed: false,
    notifications,
  };
};

/** The workbook after `operation`, or null when the engine refuses it. */
const applyOperationSafely = (workbook: Workbook, operation: Operation): Workbook | null => {
  const applied = applyOperation(workbook, operation);
  return applied.ok ? applied.workbook : null;
};
