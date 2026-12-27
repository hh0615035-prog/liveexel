// Snapshots (snapshots, P41): a named, immutable copy of a workbook's full state (main, values
// included) at one revision. The database refuses any change of a stored snapshot (a trigger);
// they go only with their workbook. Admins and members take them (P44), under a name unique in
// the workbook (ignoring case); any member lists and reads them.
import {
  Snapshot,
  SnapshotId,
  SnapshotSummary,
  UserId,
  Workbook,
  WorkbookId,
  applyMigrations,
  maxSnapshotsPerWorkbook,
} from '@livetables/contracts';
import { z } from 'zod';
import { ANY_ROLE, WRITER_ROLES, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { jsonb, sql } from '../db/sql.js';
import { loadStateWhere } from './workbooks.js';

export interface CreateSnapshotInput {
  readonly id: SnapshotId;
  readonly workbookId: WorkbookId;
  /** A display name (1 to maxNameLength characters). */
  readonly name: string;
}

export type CreateSnapshotResult =
  | { readonly status: 'created'; readonly snapshot: SnapshotSummary }
  | { readonly status: 'forbidden' }
  /** No such workbook in the actor's workspace, or it is deleted. */
  | { readonly status: 'not_found' }
  /** A snapshot with this id exists already: nothing changed. */
  | { readonly status: 'id_taken' }
  /** The workbook has a snapshot with this name already (ignoring case, P44). */
  | { readonly status: 'name_taken' }
  /** The workbook has maxSnapshotsPerWorkbook snapshots already. */
  | { readonly status: 'too_many'; readonly max: number };

// With the creator's display name as it is now (null once the account is deleted).
const SUMMARY_COLUMNS = sql`s.id, s.workbook_id, s.name, s.revision, s.created_by, s.created_at,
  (SELECT u.display_name FROM users u WHERE u.id = s.created_by) AS created_by_name`;

const SummaryRow = z.object({
  id: SnapshotId,
  workbook_id: WorkbookId,
  name: z.string(),
  revision: z.int(),
  created_by: UserId.nullable(),
  created_at: z.date(),
  created_by_name: z.string().nullable(),
});
const StateRow = SummaryRow.extend({ state: z.object({ schemaVersion: z.int() }).loose() });
const CountRow = z.object({
  snapshots: z.coerce.number().int(),
  same_name: z.coerce.number().int(),
});
const VisibleRow = z.object({ writer: z.boolean() });

const summaryOf = (raw: unknown): SnapshotSummary => {
  const row = SummaryRow.parse(raw);
  return SnapshotSummary.parse({
    id: row.id,
    workbookId: row.workbook_id,
    name: row.name,
    revision: row.revision,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: row.created_at.toISOString(),
  });
};

export const createSnapshotRepository = (db: Database) => ({
  /**
   * Copies main of a workbook of the actor's workspace, as it is now, under `name` (unique in
   * the workbook, ignoring case). Admins and members; at most maxSnapshotsPerWorkbook per
   * workbook. Never replaces a snapshot.
   */
  createSnapshot: async (
    actor: Actor,
    input: CreateSnapshotInput,
  ): Promise<CreateSnapshotResult> => {
    if (!hasRole(actor, WRITER_ROLES)) return { status: 'forbidden' };
    return db.transaction(async (tx): Promise<CreateSnapshotResult> => {
      // Main's row, held until commit so the copy is of one revision and concurrent snapshots
      // count (and see the names of) each other.
      const [visible] = await tx.query(sql`
        SELECT ${actorIsMember(actor, WRITER_ROLES)} AS writer FROM workbooks w
        WHERE w.id = ${input.workbookId} AND w.workspace_id = ${actor.workspaceId}
          AND w.deleted_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}
        FOR UPDATE OF w`);
      if (visible === undefined) return { status: 'not_found' };
      if (!VisibleRow.parse(visible).writer) return { status: 'forbidden' };
      const [count] = await tx.query(sql`
        SELECT count(*) AS snapshots,
          count(*) FILTER (WHERE lower(s.name) = lower(${input.name})) AS same_name
        FROM snapshots s
        WHERE s.workspace_id = ${actor.workspaceId} AND s.workbook_id = ${input.workbookId}
          AND ${actorIsMember(actor, WRITER_ROLES)}`);
      const counted = CountRow.parse(count);
      if (counted.same_name > 0) return { status: 'name_taken' };
      if (counted.snapshots >= maxSnapshotsPerWorkbook) {
        return { status: 'too_many', max: maxSnapshotsPerWorkbook };
      }
      const state = await loadStateWhere(
        tx,
        actor.workspaceId,
        input.workbookId,
        actorIsMember(actor, WRITER_ROLES),
      );
      if (state === null) return { status: 'not_found' };
      // The workbook row is locked, so no other snapshot of it can take the name meanwhile (the
      // unique index snapshots_name_key would refuse it anyway).
      const [raw] = await tx.query(sql`
        WITH s AS (
          INSERT INTO snapshots (workspace_id, id, workbook_id, name, revision, state, created_by)
          SELECT ${actor.workspaceId}, ${input.id}, ${input.workbookId}, ${input.name},
            ${state.workbook.revision}, ${jsonb(state.workbook)}::jsonb, ${actor.userId}
          WHERE ${actorIsMember(actor, WRITER_ROLES)}
          ON CONFLICT (workspace_id, id) DO NOTHING
          RETURNING *
        )
        SELECT ${SUMMARY_COLUMNS} FROM s`);
      return raw === undefined
        ? { status: 'id_taken' }
        : { status: 'created', snapshot: summaryOf(raw) };
    });
  },

  /** The snapshots of a workbook of the actor's workspace, newest first, without the copies. */
  listSnapshots: async (actor: Actor, workbookId: WorkbookId): Promise<SnapshotSummary[]> => {
    const rows = await db.query(sql`
      SELECT ${SUMMARY_COLUMNS} FROM snapshots s
      JOIN workbooks w ON w.workspace_id = s.workspace_id AND w.id = s.workbook_id
      WHERE s.workspace_id = ${actor.workspaceId} AND s.workbook_id = ${workbookId}
        AND w.deleted_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}
      ORDER BY s.created_at DESC, s.id`);
    return rows.map(summaryOf);
  },

  /**
   * One snapshot of a workbook of the actor's workspace, its copy upgraded to the current data
   * format; null when there is none. Any member.
   */
  loadSnapshot: async (
    actor: Actor,
    workbookId: WorkbookId,
    id: SnapshotId,
  ): Promise<Snapshot | null> => {
    const [raw] = await db.query(sql`
      SELECT ${SUMMARY_COLUMNS}, s.state FROM snapshots s
      JOIN workbooks w ON w.workspace_id = s.workspace_id AND w.id = s.workbook_id
      WHERE s.workspace_id = ${actor.workspaceId} AND s.workbook_id = ${workbookId}
        AND s.id = ${id} AND w.deleted_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}`);
    if (raw === undefined) return null;
    const row = StateRow.parse(raw);
    return Snapshot.parse({
      ...summaryOf(raw),
      workbook: Workbook.parse(applyMigrations(row.state)),
    });
  },
});

export type SnapshotRepository = ReturnType<typeof createSnapshotRepository>;
