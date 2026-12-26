// The operations log (operations_log, P41): every operation applied to main, with the revision
// it produced and who applied it. Appended by saveWorkbookParts (workbooks.ts) in the same
// transaction as the save, so a logged operation is always a saved one and the reverse. Values
// computed by the server or the worker are not user operations and are not logged.
import {
  OperationLogEntry,
  maxOperationLogEntriesListed,
  type Operation,
  type WorkbookId,
} from '@livetables/contracts';
import { z } from 'zod';
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, type Actor } from '../actor.js';
import type { Database, Queryable } from '../db/database.js';
import { jsonb, sql } from '../db/sql.js';

/**
 * Appends `operations` (one batch, in order) as revision `revision` of a workbook of the actor's
 * workspace, authored by the actor. Runs inside the save's transaction, after the
 * membership-checked header update; the insert checks the admin role again itself.
 */
export const appendOperationLog = async (
  tx: Queryable,
  actor: Actor,
  workbookId: WorkbookId,
  revision: number,
  operations: readonly Operation[],
): Promise<number> => {
  if (operations.length === 0) return 0;
  const rows = await tx.query(sql`
    INSERT INTO operations_log (workspace_id, workbook_id, revision, seq, operation, author_id)
    SELECT ${actor.workspaceId}, ${workbookId}, ${revision}, (o.ord - 1)::integer, o.op,
      ${actor.userId}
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
});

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
      SELECT l.workbook_id, l.revision, l.seq, l.operation, l.author_id, l.applied_at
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
      });
    });
  },
});

export type OperationLogRepository = ReturnType<typeof createOperationLogRepository>;
