// The run state of live cells (cell_schemas: errors, consecutive failures of their external
// source, last run, run requested), the workbook's values version, and cell history, as one save
// changes them. Used inside the save transactions of the workbook repository only.
import {
  CellId,
  failuresBeforeUnavailable,
  type CellValue,
  type TableId,
  type Workbook,
  type WorkbookId,
} from '@livetables/contracts';
import { z } from 'zod';
import { WRITER_ROLES, actorIsMember, type Actor } from '../actor.js';
import type { Queryable } from '../db/database.js';
import { jsonb, sql } from '../db/sql.js';

/** What a save records about one live cell's latest run. */
export interface CellRunUpdate {
  readonly tableId: TableId;
  readonly cellId: CellId;
  /**
   * The error codes of the run; empty when it did not fail. Absent: the stored errors stay (a
   * cell that waits for the worker keeps those of its last run).
   */
  readonly errors?: readonly string[];
  /**
   * Set by the worker's run of this cell: when it ran, and whether its external source failed
   * (consecutive failures make the source unavailable; a good run resets them).
   */
  readonly run?: { readonly at: Date; readonly sourceFailed: boolean };
  /** The cell waits for external results: the worker should run it. */
  readonly requestRun?: boolean;
}

/** A cell whose stored value a save changes. */
export interface ChangedValue {
  readonly tableId: TableId;
  readonly cellId: CellId;
  readonly value: CellValue;
  /** The cell has a schema (only live cells have run state and history). */
  readonly live: boolean;
}

const placeKey = (tableId: string, cellId: string): string => `${tableId}\u0000${cellId}`;

/** A boolean as an element of a text array cast to boolean[] (SqlParam has no boolean arrays). */
const flag = (value: boolean): string => (value ? 'true' : 'false');

/** The cells whose value differs between two versions of a workbook (new cells included). */
export const changedValues = (previous: Workbook | null, next: Workbook): ChangedValue[] => {
  const before = new Map<string, string>();
  for (const table of previous?.tables ?? []) {
    for (const cell of table.cells) {
      before.set(placeKey(table.id, cell.id), JSON.stringify(cell.value));
    }
  }
  const changed: ChangedValue[] = [];
  for (const table of next.tables) {
    for (const cell of table.cells) {
      if (before.get(placeKey(table.id, cell.id)) === JSON.stringify(cell.value)) continue;
      changed.push({
        tableId: table.id,
        cellId: cell.id,
        value: cell.value,
        live: cell.schema !== undefined,
      });
    }
  }
  return changed;
};

const BumpedRow = z.object({ bumped: z.coerce.number().int() });

/**
 * Writes the run state of `updates` and marks every live cell whose value or visible state
 * (errors, unavailable) changes with `newVersion`. Returns how many cells got `newVersion`.
 * The workbook row must be locked by the caller's transaction.
 */
export const updateCellRuns = async (
  tx: Queryable,
  actor: Actor,
  workbookId: WorkbookId,
  updates: readonly CellRunUpdate[],
  changed: readonly ChangedValue[],
  newVersion: number,
): Promise<number> => {
  const rows = new Map<
    string,
    {
      tableId: string;
      cellId: string;
      valueChanged: boolean;
      update: CellRunUpdate | undefined;
    }
  >();
  for (const cell of changed) {
    if (!cell.live) continue;
    rows.set(placeKey(cell.tableId, cell.cellId), {
      tableId: cell.tableId,
      cellId: cell.cellId,
      valueChanged: true,
      update: undefined,
    });
  }
  for (const update of updates) {
    const key = placeKey(update.tableId, update.cellId);
    const row = rows.get(key);
    rows.set(key, {
      tableId: update.tableId,
      cellId: update.cellId,
      valueChanged: row?.valueChanged ?? false,
      update,
    });
  }
  if (rows.size === 0) return 0;
  const list = [...rows.values()];
  const errorsOf = (update: CellRunUpdate | undefined): string | null =>
    update?.errors === undefined || update.errors.length === 0
      ? null
      : jsonb([...new Set(update.errors)].sort());
  const [raw] = await tx.query(sql`
    WITH u AS (
      SELECT * FROM unnest(
        ${list.map((r) => r.tableId)}::text[],
        ${list.map((r) => r.cellId)}::text[],
        ${list.map((r) => flag(r.valueChanged))}::boolean[],
        ${list.map((r) => flag(r.update?.errors !== undefined))}::boolean[],
        ${list.map((r) => errorsOf(r.update))}::jsonb[],
        ${list.map((r) => flag(r.update?.run !== undefined))}::boolean[],
        ${list.map((r) => flag(r.update?.run?.sourceFailed ?? false))}::boolean[],
        ${list.map((r) => r.update?.run?.at.toISOString() ?? null)}::timestamptz[],
        ${list.map((r) => flag(r.update?.requestRun ?? false))}::boolean[]
      ) AS u(table_id, cell_id, value_changed, has_state, errors, ran, source_failed, run_at,
        request_run)
    ),
    updated AS (
      UPDATE cell_schemas cs SET
        errors = CASE WHEN u.has_state THEN u.errors ELSE cs.errors END,
        failure_count = CASE
          WHEN u.ran AND u.source_failed THEN cs.failure_count + 1
          WHEN u.ran THEN 0
          ELSE cs.failure_count END,
        failing_since = CASE
          WHEN u.ran AND u.source_failed THEN COALESCE(cs.failing_since, u.run_at)
          WHEN u.ran THEN NULL
          ELSE cs.failing_since END,
        last_run_at = CASE WHEN u.ran THEN u.run_at ELSE cs.last_run_at END,
        run_requested_at = CASE
          WHEN u.request_run THEN COALESCE(cs.run_requested_at, now())
          WHEN u.ran THEN NULL
          ELSE cs.run_requested_at END,
        values_version = CASE
          WHEN u.value_changed
            OR (u.has_state AND cs.errors IS DISTINCT FROM u.errors)
            OR (u.ran AND (
              (CASE WHEN u.source_failed THEN cs.failure_count + 1 ELSE 0 END)
                >= ${failuresBeforeUnavailable}
            ) <> (cs.failure_count >= ${failuresBeforeUnavailable}))
          THEN ${newVersion}
          ELSE cs.values_version END
      FROM u
      WHERE cs.workspace_id = ${actor.workspaceId} AND cs.workbook_id = ${workbookId}
        AND cs.table_id = u.table_id AND cs.cell_id = u.cell_id
        AND ${actorIsMember(actor, WRITER_ROLES)}
      RETURNING cs.values_version
    )
    SELECT count(*) FILTER (WHERE values_version = ${newVersion}) AS bumped FROM updated`);
  return BumpedRow.parse(raw).bumped;
};

/**
 * Stores the new value of each changed live cell whose settings have historyEnabled as its newest
 * history entry, unless it equals the newest stored one. Writers only, checked in the statement.
 */
export const recordChangedHistory = async (
  tx: Queryable,
  actor: Actor,
  workbookId: WorkbookId,
  changed: readonly ChangedValue[],
): Promise<void> => {
  const live = changed.filter((cell) => cell.live);
  if (live.length === 0) return;
  await tx.query(sql`
    INSERT INTO cell_history (workspace_id, workbook_id, table_id, cell_id, value)
    SELECT cs.workspace_id, cs.workbook_id, cs.table_id, cs.cell_id, v.value
    FROM unnest(
      ${live.map((c) => c.tableId)}::text[],
      ${live.map((c) => c.cellId)}::text[],
      ${live.map((c) => jsonb(c.value))}::jsonb[]
    ) AS v(table_id, cell_id, value)
    JOIN cell_schemas cs
      ON cs.workspace_id = ${actor.workspaceId} AND cs.workbook_id = ${workbookId}
        AND cs.table_id = v.table_id AND cs.cell_id = v.cell_id
    WHERE cs.settings @> '{"historyEnabled": true}'::jsonb
      AND ${actorIsMember(actor, WRITER_ROLES)}
      AND v.value IS DISTINCT FROM (
        SELECT h.value FROM cell_history h
        WHERE h.workspace_id = cs.workspace_id AND h.workbook_id = cs.workbook_id
          AND h.table_id = cs.table_id AND h.cell_id = cs.cell_id
        ORDER BY h.id DESC
        LIMIT 1
      )`);
};

const RunStateRow = z.object({
  cell_id: z.string(),
  errors: z.array(z.string()).nullable(),
  failure_count: z.int(),
  failing_since: z.date().nullable(),
});

/** The stored run state of one live cell. */
export interface StoredRunState {
  readonly cellId: CellId;
  readonly errors: readonly string[];
  /** Since when its source fails, once it failed failuresBeforeUnavailable runs in a row. */
  readonly unavailableSince: Date | null;
}

/** Live cells of a workbook whose value or state changed after `since`. */
export const runStatesSince = async (
  tx: Queryable,
  actor: Actor,
  workbookId: WorkbookId,
  since: number,
): Promise<StoredRunState[]> => {
  const rows = await tx.query(sql`
    SELECT cs.cell_id, cs.errors, cs.failure_count, cs.failing_since
    FROM cell_schemas cs
    WHERE cs.workspace_id = ${actor.workspaceId} AND cs.workbook_id = ${workbookId}
      AND cs.values_version > ${since} AND ${actorIsMember(actor)}
    ORDER BY cs.cell_id`);
  return rows.map((raw) => {
    const row = RunStateRow.parse(raw);
    return {
      cellId: CellId.parse(row.cell_id),
      errors: row.errors ?? [],
      unavailableSince: row.failure_count >= failuresBeforeUnavailable ? row.failing_since : null,
    };
  });
};
