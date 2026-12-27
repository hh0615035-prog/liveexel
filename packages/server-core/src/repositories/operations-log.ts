// The operations log (operations_log, P41): every operation applied to main, with the revision
// it produced and who applied it. Appended by saveWorkbookParts (workbooks.ts) in the same
// transaction as the save, so a logged operation is always a saved one and the reverse. Values
// computed by the server or the worker are not user operations and are not logged.
import {
  BranchId,
  ChangeHistory,
  OPERATION_KINDS,
  Operation,
  OperationKindName,
  OperationLogEntry,
  SnapshotId,
  UserId,
  maxHistoryRevisionsListed,
  maxMergeLogEntries,
  maxOperationLogEntriesListed,
  maxRollbackLogEntries,
  type WorkbookId,
} from '@livetables/contracts';
import { z } from 'zod';
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, type Actor } from '../actor.js';
import type { Database, Queryable } from '../db/database.js';
import { jsonb, sql } from '../db/sql.js';

/** Where logged operations came from when they are not the acting admin's own (P43). */
export interface LogOrigin {
  /** The approved draft's author, recorded as the operations' author. */
  readonly authorId: UserId;
  readonly branchId: BranchId;
  readonly branchName: string | null;
}

/** What a rollback (P44) restored: main as it was after `revision`, maybe through a snapshot. */
export interface LogRollback {
  readonly revision: number;
  readonly snapshotId: SnapshotId | null;
  readonly snapshotName: string | null;
}

/**
 * Appends `operations` (one batch, in order) as revision `revision` of a workbook of the actor's
 * workspace, authored by the actor, or by the author of the approved draft they came from
 * (`origin`), with the author's display name as it is now; a rollback records what it restored
 * (`rollback`, P44). Runs inside the save's transaction,
 * after the membership-checked header update; the insert checks the admin role again itself.
 */
export const appendOperationLog = async (
  tx: Queryable,
  actor: Actor,
  workbookId: WorkbookId,
  revision: number,
  operations: readonly Operation[],
  origin: LogOrigin | null = null,
  rollback: LogRollback | null = null,
): Promise<number> => {
  if (operations.length === 0) return 0;
  const authorId = origin?.authorId ?? actor.userId;
  const rows = await tx.query(sql`
    INSERT INTO operations_log (workspace_id, workbook_id, revision, seq, operation, author_id,
      author_name, branch_id, branch_name, rollback_revision, rollback_snapshot_id,
      rollback_snapshot_name)
    SELECT ${actor.workspaceId}, ${workbookId}, ${revision}, (o.ord - 1)::integer, o.op,
      ${authorId}, (SELECT u.display_name FROM users u WHERE u.id = ${authorId}),
      ${origin?.branchId ?? null}, ${origin?.branchName ?? null},
      ${rollback?.revision ?? null}::integer, ${rollback?.snapshotId ?? null},
      ${rollback?.snapshotName ?? null}
    FROM jsonb_array_elements(${jsonb(operations)}::jsonb) WITH ORDINALITY AS o(op, ord)
    WHERE ${actorIsMember(actor, ADMIN_ROLES)}
    RETURNING seq`);
  if (rows.length !== operations.length) throw new Error('operations log append was refused');
  return rows.length;
};

const LogRow = z.object({
  workbook_id: z.string(),
  revision: z.int(),
  seq: z.int(),
  operation: z.unknown(),
  author_id: z.string().nullable(),
  applied_at: z.date(),
  author_name: z.string().nullable(),
  branch_id: z.string().nullable(),
  branch_name: z.string().nullable(),
  rollback_revision: z.int().nullable(),
  rollback_snapshot_id: z.string().nullable(),
  rollback_snapshot_name: z.string().nullable(),
});

/** What main gained after a revision, for a merge's conflict check (P43). */
export type OperationsSince =
  | { readonly status: 'listed'; readonly operations: readonly Operation[] }
  /** More than maxMergeLogEntries: the draft is too old to merge. */
  | { readonly status: 'too_many' };

const OperationRow = z.object({ operation: z.unknown() });

/** The operations a rollback (P44) undoes: every one main gained after a revision. */
export type RollbackOperations =
  | { readonly status: 'listed'; readonly operations: readonly Operation[] }
  /** More than maxRollbackLogEntries: too far back. */
  | { readonly status: 'too_many' }
  /**
   * Some revision in between has no logged operations (from before the log, P41, or saved
   * without operations): its changes could not be undone.
   */
  | { readonly status: 'incomplete' };

const RevisionCountRow = z.object({ revisions: z.coerce.number().int() });

const HistoryRow = z.object({
  revision: z.int(),
  applied_at: z.date(),
  operations: z.coerce.number().int(),
  author_id: UserId.nullable(),
  author_name: z.string().nullable(),
  branch_id: BranchId.nullable(),
  branch_name: z.string().nullable(),
  rollback_revision: z.int().nullable(),
  rollback_snapshot_id: SnapshotId.nullable(),
  rollback_snapshot_name: z.string().nullable(),
  kinds: z.array(z.object({ kind: OperationKindName, count: z.coerce.number().int() })),
});

const kindOrder = (kind: OperationKindName): number => OPERATION_KINDS.indexOf(kind);

export const createOperationLogRepository = (db: Database) => ({
  /**
   * The operations applied to main of a workbook of the actor's workspace after revision
   * `afterRevision`, oldest first (by revision, then their place in the batch), at most
   * maxOperationLogEntriesListed. Any member. Empty for an unknown or deleted workbook.
   */
  listOperationLog: async (
    actor: Actor,
    workbookId: WorkbookId,
    afterRevision = 0,
  ): Promise<OperationLogEntry[]> => {
    const rows = await db.query(sql`
      SELECT l.workbook_id, l.revision, l.seq, l.operation, l.author_id, l.applied_at,
        l.author_name, l.branch_id, l.branch_name, l.rollback_revision, l.rollback_snapshot_id,
        l.rollback_snapshot_name
      FROM operations_log l
      JOIN workbooks w ON w.workspace_id = l.workspace_id AND w.id = l.workbook_id
      WHERE l.workspace_id = ${actor.workspaceId} AND l.workbook_id = ${workbookId}
        AND l.revision > ${afterRevision} AND w.deleted_at IS NULL
        AND ${actorIsMember(actor, ANY_ROLE)}
      ORDER BY l.revision, l.seq
      LIMIT ${maxOperationLogEntriesListed}`);
    return rows.map((raw) => {
      const row = LogRow.parse(raw);
      return OperationLogEntry.parse({
        workbookId: row.workbook_id,
        revision: row.revision,
        seq: row.seq,
        operation: row.operation,
        authorId: row.author_id,
        appliedAt: row.applied_at.toISOString(),
        authorName: row.author_name,
        branchId: row.branch_id,
        branchName: row.branch_name,
        rollbackRevision: row.rollback_revision,
        rollbackSnapshotId: row.rollback_snapshot_id,
        rollbackSnapshotName: row.rollback_snapshot_name,
      });
    });
  },

  /**
   * Every operation applied to main of a workbook of the actor's workspace after revision
   * `afterRevision`, oldest first, for the conflict check of a merge (P43). Any member. Empty for
   * an unknown or deleted workbook; `too_many` past maxMergeLogEntries.
   */
  loadOperationsSince: async (
    actor: Actor,
    workbookId: WorkbookId,
    afterRevision: number,
  ): Promise<OperationsSince> => {
    const rows = await db.query(sql`
      SELECT l.operation FROM operations_log l
      JOIN workbooks w ON w.workspace_id = l.workspace_id AND w.id = l.workbook_id
      WHERE l.workspace_id = ${actor.workspaceId} AND l.workbook_id = ${workbookId}
        AND l.revision > ${afterRevision} AND w.deleted_at IS NULL
        AND ${actorIsMember(actor, ANY_ROLE)}
      ORDER BY l.revision, l.seq
      LIMIT ${maxMergeLogEntries + 1}`);
    if (rows.length > maxMergeLogEntries) return { status: 'too_many' };
    return {
      status: 'listed',
      operations: rows.map((raw) => Operation.parse(OperationRow.parse(raw).operation)),
    };
  },

  /**
   * Every operation applied to main of a workbook of the actor's workspace after revision
   * `afterRevision` up to `throughRevision` (main's revision as the caller loaded it), oldest
   * first, for a rollback (P44). `incomplete` unless every revision in between has logged
   * operations; `too_many` past maxRollbackLogEntries. Any member (the caller checks the
   * role; the save checks it again). Empty for an unknown or deleted workbook.
   */
  loadRollbackOperations: async (
    actor: Actor,
    workbookId: WorkbookId,
    afterRevision: number,
    throughRevision: number,
  ): Promise<RollbackOperations> => {
    if (throughRevision <= afterRevision) return { status: 'listed', operations: [] };
    const scope = sql`
      FROM operations_log l
      JOIN workbooks w ON w.workspace_id = l.workspace_id AND w.id = l.workbook_id
      WHERE l.workspace_id = ${actor.workspaceId} AND l.workbook_id = ${workbookId}
        AND l.revision > ${afterRevision} AND l.revision <= ${throughRevision}
        AND w.deleted_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}`;
    const [counted] = await db.query(sql`SELECT count(DISTINCT l.revision) AS revisions ${scope}`);
    const revisions = counted === undefined ? 0 : RevisionCountRow.parse(counted).revisions;
    if (revisions !== throughRevision - afterRevision) {
      return { status: 'incomplete' };
    }
    const rows = await db.query(sql`
      SELECT l.operation ${scope}
      ORDER BY l.revision, l.seq
      LIMIT ${maxRollbackLogEntries + 1}`);
    if (rows.length > maxRollbackLogEntries) return { status: 'too_many' };
    return {
      status: 'listed',
      operations: rows.map((raw) => Operation.parse(OperationRow.parse(raw).operation)),
    };
  },

  /**
   * The change history of main of a workbook of the actor's workspace (P44): one summary per
   * logged revision, newest first, before revision `before` (null: from the newest), at most
   * maxHistoryRevisionsListed. Any member. Empty for an unknown or deleted workbook.
   */
  listRevisionHistory: async (
    actor: Actor,
    workbookId: WorkbookId,
    before: number | null,
  ): Promise<ChangeHistory> => {
    // Every operation of one revision shares its author, draft and rollback: the first one's
    // are the revision's.
    const rows = await db.query(sql`
      SELECT l.revision, min(l.applied_at) AS applied_at, count(*) AS operations,
        (array_agg(l.author_id ORDER BY l.seq))[1] AS author_id,
        (array_agg(l.author_name ORDER BY l.seq))[1] AS author_name,
        (array_agg(l.branch_id ORDER BY l.seq))[1] AS branch_id,
        (array_agg(l.branch_name ORDER BY l.seq))[1] AS branch_name,
        (array_agg(l.rollback_revision ORDER BY l.seq))[1] AS rollback_revision,
        (array_agg(l.rollback_snapshot_id ORDER BY l.seq))[1] AS rollback_snapshot_id,
        (array_agg(l.rollback_snapshot_name ORDER BY l.seq))[1] AS rollback_snapshot_name,
        (
          SELECT jsonb_agg(jsonb_build_object('kind', k.kind, 'count', k.n))
          FROM (
            SELECT k.operation->>'kind' AS kind, count(*) AS n FROM operations_log k
            WHERE k.workspace_id = l.workspace_id AND k.workbook_id = l.workbook_id
              AND k.revision = l.revision
            GROUP BY 1
          ) AS k
        ) AS kinds
      FROM operations_log l
      JOIN workbooks w ON w.workspace_id = l.workspace_id AND w.id = l.workbook_id
      WHERE l.workspace_id = ${actor.workspaceId} AND l.workbook_id = ${workbookId}
        AND (${before}::integer IS NULL OR l.revision < ${before}::integer)
        AND w.deleted_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}
      GROUP BY l.workspace_id, l.workbook_id, l.revision
      ORDER BY l.revision DESC
      LIMIT ${maxHistoryRevisionsListed + 1}`);
    const page = rows.slice(0, maxHistoryRevisionsListed).map((raw) => {
      const row = HistoryRow.parse(raw);
      return {
        revision: row.revision,
        appliedAt: row.applied_at.toISOString(),
        authorId: row.author_id,
        authorName: row.author_name,
        branchId: row.branch_id,
        branchName: row.branch_name,
        operations: row.operations,
        kinds: [...row.kinds].sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind)),
        rollback:
          row.rollback_revision === null
            ? null
            : {
                revision: row.rollback_revision,
                snapshotId: row.rollback_snapshot_id,
                snapshotName: row.rollback_snapshot_name,
              },
      };
    });
    const last = page.at(-1);
    return ChangeHistory.parse({
      revisions: page,
      nextBefore:
        rows.length > maxHistoryRevisionsListed && last !== undefined ? last.revision : null,
    });
  },
});

export type OperationLogRepository = ReturnType<typeof createOperationLogRepository>;
