// Snapshots (snapshots, P41): a named, immutable copy of a workbook's full state (main, values
// included) at one revision. The database refuses any change of a stored snapshot (a trigger);
// they go only with their workbook. Admins take them; any member lists and reads them.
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
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, hasRole, type Actor } from '../actor.js';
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
  /** The workbook has maxSnapshotsPerWorkbook snapshots already. */
  | { readonly status: 'too_many'; readonly max: number };

const SUMMARY_COLUMNS = sql`s.id, s.workbook_id, s.name, s.revision, s.created_by, s.created_at`;

const SummaryRow = z.object({
  id: SnapshotId,
  workbook_id: WorkbookId,
  name: z.string(),
  revision: z.int(),
  created_by: UserId.nullable(),
  created_at: z.date(),
});
const StateRow = SummaryRow.extend({ state: z.object({ schemaVersion: z.int() }).loose() });
const CountRow = z.object({ snapshots: z.coerce.number().int() });
const VisibleRow = z.object({ admin: z.boolean() });

const summaryOf = (raw: unknown): SnapshotSummary => {
  const row = SummaryRow.parse(raw);
  return SnapshotSummary.parse({
    id: row.id,
    workbookId: row.workbook_id,
    name: row.name,
    revision: row.revision,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  });
};

export const createSnapshotRepository = (db: Database) => ({
  /**
   * Copies main of a workbook of the actor's workspace, as it is now, under `name`. Admins only;
   * at most maxSnapshotsPerWorkbook per workbook. Never replaces a snapshot.
   */
  createSnapshot: async (
    actor: Actor,
    input: CreateSnapshotInput,
  ): Promise<CreateSnapshotResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    return db.transaction(async (tx): Promise<CreateSnapshotResult> => {
      // Main's row, held until commit so the copy is of one revision and concurrent snapshots
      // count each other.
      const [visible] = await tx.query(sql`
        SELECT ${actorIsMember(actor, ADMIN_ROLES)} AS admin FROM workbooks w
        WHERE w.id = ${input.workbookId} AND w.workspace_id = ${actor.workspaceId}
          AND w.deleted_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}
        FOR UPDATE OF w`);
      if (visible === undefined) return { status: 'not_found' };
      if (!VisibleRow.parse(visible).admin) return { status: 'forbidden' };
      const [count] = await tx.query(sql`
        SELECT count(*) AS snapshots FROM snapshots s
        WHERE s.workspace_id = ${actor.workspaceId} AND s.workbook_id = ${input.workbookId}
          AND ${actorIsMember(actor, ADMIN_ROLES)}`);
      if (CountRow.parse(count).snapshots >= maxSnapshotsPerWorkbook) {
        return { status: 'too_many', max: maxSnapshotsPerWorkbook };
      }
      const state = await loadStateWhere(
        tx,
        actor.workspaceId,
        input.workbookId,
        actorIsMember(actor, ADMIN_ROLES),
      );
      if (state === null) return { status: 'not_found' };
      const [raw] = await tx.query(sql`
        INSERT INTO snapshots AS s
          (workspace_id, id, workbook_id, name, revision, state, created_by)
        SELECT ${actor.workspaceId}, ${input.id}, ${input.workbookId}, ${input.name},
          ${state.workbook.revision}, ${jsonb(state.workbook)}::jsonb, ${actor.userId}
        WHERE ${actorIsMember(actor, ADMIN_ROLES)}
        ON CONFLICT (workspace_id, id) DO NOTHING
        RETURNING ${SUMMARY_COLUMNS}`);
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
