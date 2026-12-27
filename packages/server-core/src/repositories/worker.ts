// What the background worker (apps/worker) reads across workspaces: the live cells it may have to
// run, the member it acts as in each workspace, and the daily log clean-up. Like the sign-in and
// key rotation repositories, its methods take no Actor: no request or member reaches them, only
// the worker process. Everything the worker reads or writes inside a workbook still goes through
// the workbook repository with the actor returned by actorForWorkspace.
import {
  CellId,
  CellSettings,
  TableId,
  UserId,
  WorkbookId,
  WorkspaceId,
  cellHistoryDownsampleAfterDays,
  cellHistoryDownsampleMinutes,
  cellHistoryRetentionDays,
  notificationRetentionDays,
  requestLogRetentionDays,
  securityLogRetentionDays,
  webhookDedupeHours,
} from '@livetables/contracts';
import { z } from 'zod';
import type { Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { sql } from '../db/sql.js';

/**
 * A live cell the worker may have to run: it has a schedule, a run was requested, or its external
 * source failed last time (it is retried with backoff).
 */
export interface RunnableCell {
  readonly workspaceId: WorkspaceId;
  readonly workbookId: WorkbookId;
  readonly tableId: TableId;
  readonly cellId: CellId;
  /** Null: the default settings (no schedule). */
  readonly settings: CellSettings | null;
  readonly lastRunAt: Date | null;
  /**
   * The latest request for a run (a new or changed httpGet cell, or a changed dependency); null
   * when none is waiting.
   */
  readonly runRequestedAt: Date | null;
  /** Consecutive runs whose external source failed (0 after a good run). */
  readonly failureCount: number;
  /** The workbook's revision now. */
  readonly revision: number;
}

/** Where to continue listing: after this cell. */
export interface RunnableCursor {
  readonly workspaceId: WorkspaceId;
  readonly workbookId: WorkbookId;
  readonly tableId: TableId;
  readonly cellId: CellId;
}

export interface DeletedLogs {
  readonly requestLog: number;
  readonly securityLog: number;
  /** Webhook event keys older than webhookDedupeHours (P37). */
  readonly webhookEvents: number;
  /** Notifications (with their email records) older than notificationRetentionDays (P38). */
  readonly notifications: number;
  /** Email bounce and complaint reports older than notificationRetentionDays (P38). */
  readonly emailBounces: number;
  /** Cell history entries older than cellHistoryRetentionDays (P44). */
  readonly cellHistoryExpired: number;
  /**
   * Cell history entries older than cellHistoryDownsampleAfterDays that were not the newest of
   * their cell in their cellHistoryDownsampleMinutes period (P44).
   */
  readonly cellHistoryDownsampled: number;
}

const RunnableRow = z.object({
  workspace_id: WorkspaceId,
  workbook_id: WorkbookId,
  table_id: TableId,
  cell_id: CellId,
  settings: CellSettings.nullable(),
  last_run_at: z.date().nullable(),
  run_requested_at: z.date().nullable(),
  failure_count: z.int(),
  revision: z.int(),
});
const AdminRow = z.object({ user_id: UserId });
const CountRow = z.object({ deleted: z.coerce.number().int() });

const HOUR_MILLIS = 60 * 60 * 1000;
const DAY_MILLIS = 24 * HOUR_MILLIS;

export const createWorkerRepository = (db: Database) => ({
  /**
   * Up to `limit` live cells of workbooks that are not deleted, not paused, with a schedule, a
   * requested run or a failing source, after `cursor`, in a stable order. When each one is due is
   * decided by the caller.
   */
  listRunnableCells: async (
    limit: number,
    cursor: RunnableCursor | null,
  ): Promise<RunnableCell[]> => {
    const after =
      cursor === null
        ? sql`TRUE`
        : sql`(cs.workspace_id, cs.workbook_id, cs.table_id, cs.cell_id) >
            (${cursor.workspaceId}::text, ${cursor.workbookId}::text, ${cursor.tableId}::text,
              ${cursor.cellId}::text)`;
    const rows = await db.query(sql`
      SELECT cs.workspace_id, cs.workbook_id, cs.table_id, cs.cell_id, cs.settings,
        cs.last_run_at, cs.run_requested_at, cs.failure_count, w.revision
      FROM cell_schemas cs
      JOIN workbooks w ON w.workspace_id = cs.workspace_id AND w.id = cs.workbook_id
      WHERE w.deleted_at IS NULL
        AND (cs.settings IS NULL OR NOT cs.settings @> '{"paused": true}'::jsonb)
        AND (cs.run_requested_at IS NOT NULL OR cs.settings ? 'schedule' OR cs.failure_count > 0)
        AND ${after}
      ORDER BY cs.workspace_id, cs.workbook_id, cs.table_id, cs.cell_id
      LIMIT ${limit}`);
    return rows.map((raw) => {
      const row = RunnableRow.parse(raw);
      return {
        workspaceId: row.workspace_id,
        workbookId: row.workbook_id,
        tableId: row.table_id,
        cellId: row.cell_id,
        settings: row.settings,
        lastRunAt: row.last_run_at,
        runRequestedAt: row.run_requested_at,
        failureCount: row.failure_count,
        revision: row.revision,
      };
    });
  },

  /**
   * The member the worker acts as in a workspace: its earliest unblocked admin (values are
   * written like an admin's save). Null when the workspace has none; its cells do not run.
   */
  actorForWorkspace: async (workspaceId: WorkspaceId): Promise<Actor | null> => {
    const [raw] = await db.query(sql`
      SELECT m.user_id FROM members m
      WHERE m.workspace_id = ${workspaceId} AND m.role = 'admin' AND m.blocked_at IS NULL
      ORDER BY m.created_at, m.user_id
      LIMIT 1`);
    if (raw === undefined) return null;
    return { userId: AdminRow.parse(raw).user_id, workspaceId, role: 'admin' };
  },

  /**
   * Deletes request_log rows older than requestLogRetentionDays and security_log rows older than
   * securityLogRetentionDays, webhook event keys older than webhookDedupeHours (they no
   * longer count as repeats), and notifications, their emails and bounce reports older than
   * notificationRetentionDays, counted back from `now`. Cell history (P44): entries older than
   * cellHistoryRetentionDays go; of older than cellHistoryDownsampleAfterDays, only the newest of
   * each cell in each cellHistoryDownsampleMinutes period stays.
   */
  deleteExpiredLogs: async (now: Date): Promise<DeletedLogs> => {
    const requestCutoff = new Date(now.getTime() - requestLogRetentionDays * DAY_MILLIS);
    const securityCutoff = new Date(now.getTime() - securityLogRetentionDays * DAY_MILLIS);
    const eventCutoff = new Date(now.getTime() - webhookDedupeHours * HOUR_MILLIS);
    const [requests] = await db.query(sql`
      WITH d AS (DELETE FROM request_log WHERE created_at < ${requestCutoff} RETURNING 1)
      SELECT count(*) AS deleted FROM d`);
    const [security] = await db.query(sql`
      WITH d AS (DELETE FROM security_log WHERE created_at < ${securityCutoff} RETURNING 1)
      SELECT count(*) AS deleted FROM d`);
    const [events] = await db.query(sql`
      WITH d AS (DELETE FROM webhook_events WHERE received_at < ${eventCutoff} RETURNING 1)
      SELECT count(*) AS deleted FROM d`);
    const notificationCutoff = new Date(now.getTime() - notificationRetentionDays * DAY_MILLIS);
    const [notifications] = await db.query(sql`
      WITH d AS (DELETE FROM notifications WHERE created_at < ${notificationCutoff} RETURNING 1)
      SELECT count(*) AS deleted FROM d`);
    const [bounces] = await db.query(sql`
      WITH d AS (DELETE FROM email_bounces WHERE bounced_at < ${notificationCutoff} RETURNING 1)
      SELECT count(*) AS deleted FROM d`);
    const historyCutoff = new Date(now.getTime() - cellHistoryRetentionDays * DAY_MILLIS);
    const [historyExpired] = await db.query(sql`
      WITH d AS (DELETE FROM cell_history WHERE recorded_at < ${historyCutoff} RETURNING 1)
      SELECT count(*) AS deleted FROM d`);
    const downsampleCutoff = new Date(now.getTime() - cellHistoryDownsampleAfterDays * DAY_MILLIS);
    const periodSeconds = cellHistoryDownsampleMinutes * 60;
    const [downsampled] = await db.query(sql`
      WITH ranked AS (
        SELECT h.id, row_number() OVER (
          PARTITION BY h.workspace_id, h.workbook_id, h.table_id, h.cell_id,
            floor(extract(epoch FROM h.recorded_at) / ${periodSeconds}::integer)
          ORDER BY h.id DESC
        ) AS n
        FROM cell_history h
        WHERE h.recorded_at < ${downsampleCutoff}
      ),
      d AS (
        DELETE FROM cell_history h USING ranked r WHERE h.id = r.id AND r.n > 1 RETURNING 1
      )
      SELECT count(*) AS deleted FROM d`);
    return {
      cellHistoryExpired: CountRow.parse(historyExpired).deleted,
      cellHistoryDownsampled: CountRow.parse(downsampled).deleted,
      requestLog: CountRow.parse(requests).deleted,
      securityLog: CountRow.parse(security).deleted,
      webhookEvents: CountRow.parse(events).deleted,
      notifications: CountRow.parse(notifications).deleted,
      emailBounces: CountRow.parse(bounces).deleted,
    };
  },
});

export type WorkerRepository = ReturnType<typeof createWorkerRepository>;
