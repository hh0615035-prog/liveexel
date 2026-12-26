// The operations log (operations_log, P41): every operation applied to main, with the revision
// it produced and who applied it. Appended by saveWorkbookParts (workbooks.ts) in the same
// transaction as the save, so a logged operation is always a saved one and the reverse. Values
// computed by the server or the worker are not user operations and are not logged.
import {
  Operation,
  OperationLogEntry,
  maxMergeLogEntries,
  maxOperationLogEntriesListed,
  type BranchId,
  type UserId,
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

/**
 * Appends `operations` (one batch, in order) as revision `revision` of a workbook of the actor's
 * workspace, authored by the actor, or by the author of the approved draft they came from
 * (`origin`), with the author's display name as it is now. Runs inside the save's transaction,
 * after the membership-checked header update; the insert checks the admin role again itself.
 */
export const appendOperationLog = async (
  tx: Queryable,
  actor: Actor,
  workbookId: WorkbookId,
  revision: number,
  operations: readonly Operation[],
  origin: LogOrigin | null = null,
): Promise<number> => {
  if (operations.length === 0) return 0;
  const authorId = origin?.authorId ?? actor.userId;
  const rows = await tx.query(sql`
    INSERT INTO operations_log (workspace_id, workbook_id, revision, seq, operation, author_id,
      author_name, branch_id, branch_name)
    SELECT ${actor.workspaceId}, ${workbookId}, ${revision}, (o.ord - 1)::integer, o.op,
      ${authorId}, (SELECT u.display_name FROM users u WHERE u.id = ${authorId}),
      ${origin?.branchId ?? null}, ${origin?.branchName ?? null}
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
});

/** What main gained after a revision, for a merge's conflict check (P43). */
export type OperationsSince =
  | { readonly status: 'listed'; readonly operations: readonly Operation[] }
  /** More than maxMergeLogEntries: the draft is too old to merge. */
  | { readonly status: 'too_many' };

const OperationRow = z.object({ operation: z.unknown() });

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
        l.author_name, l.branch_id, l.branch_name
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
});

export type OperationLogRepository = ReturnType<typeof createOperationLogRepository>;
