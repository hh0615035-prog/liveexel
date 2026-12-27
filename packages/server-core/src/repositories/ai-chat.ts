// The AI debugger's chat history (P47): a member's own conversation about one cell with a schema
// (table ai_chat_messages). Every statement is limited to the actor's own messages in the actor's
// workspace, checked against the membership and a live (not deleted) workbook in the database.
// The history is never part of the workbook: snapshots, exports and public links never see it.
import {
  AiChatMessage,
  AiChatRole,
  AiFix,
  maxAiAnswerChars,
  maxAiChatMessagesPerCell,
  maxAiDebugFixes,
} from '@livetables/contracts';
import { z } from 'zod';
import { ANY_ROLE, actorIsMember, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { jsonb, sql } from '../db/sql.js';
import type { CellAddress } from './cell-history.js';

/** A message to store: who wrote it, its text and (assistant only) its suggested fixes. */
export interface NewChatMessage {
  readonly role: AiChatRole;
  readonly text: string;
  readonly fixes: readonly AiFix[];
}

const MessageRow = z.object({
  id: z.coerce.number().int().min(1),
  role: AiChatRole,
  content: z.string(),
  fixes: z.unknown(),
  created_at: z.date(),
});

const messageOf = (raw: unknown): AiChatMessage => {
  const row = MessageRow.parse(raw);
  return AiChatMessage.parse({
    id: row.id,
    role: row.role,
    text: row.content,
    fixes: row.fixes,
    createdAt: row.created_at.toISOString(),
  });
};

const NewMessage = z
  .object({
    role: AiChatRole,
    text: z.string().max(maxAiAnswerChars),
    fixes: z.array(AiFix).max(maxAiDebugFixes),
  })
  .strict();

const DeletedRow = z.object({ deleted: z.coerce.number().int().min(0) });

/** The workbook is the actor's, in their workspace, and not deleted. */
const liveWorkbook = (actor: Actor, cell: CellAddress) => sql`
  EXISTS (
    SELECT 1 FROM workbooks w
    WHERE w.workspace_id = ${actor.workspaceId} AND w.id = ${cell.workbookId}
      AND w.deleted_at IS NULL
  )`;

export const createAiChatRepository = (db: Database) => ({
  /** The actor's own messages about the cell, oldest first (any role; empty when none). */
  listCellChat: async (actor: Actor, cell: CellAddress): Promise<AiChatMessage[]> => {
    const rows = await db.query(sql`
      SELECT m.id, m.role, m.content, m.fixes, m.created_at FROM (
        SELECT c.id, c.role, c.content, c.fixes, c.created_at FROM ai_chat_messages c
        WHERE c.workspace_id = ${actor.workspaceId} AND c.workbook_id = ${cell.workbookId}
          AND c.table_id = ${cell.tableId} AND c.cell_id = ${cell.cellId}
          AND c.user_id = ${actor.userId}
          AND ${actorIsMember(actor, ANY_ROLE)} AND ${liveWorkbook(actor, cell)}
        ORDER BY c.id DESC
        LIMIT ${maxAiChatMessagesPerCell}
      ) m
      ORDER BY m.id`);
    return rows.map(messageOf);
  },

  /**
   * Appends messages to the actor's chat about the cell, then keeps only the newest
   * maxAiChatMessagesPerCell. Any role (a viewer may ask too: the chat is theirs, not the
   * workbook's). Null when the cell has no schema, the workbook is not the actor's or is deleted.
   */
  appendCellChat: async (
    actor: Actor,
    cell: CellAddress,
    messages: readonly NewChatMessage[],
  ): Promise<AiChatMessage[] | null> => {
    const checked = messages.map((message) => NewMessage.parse(message));
    if (checked.length === 0) return [];
    return db.transaction(async (tx) => {
      const rows = await tx.query(sql`
        INSERT INTO ai_chat_messages
          (workspace_id, workbook_id, table_id, cell_id, user_id, role, content, fixes)
        SELECT cs.workspace_id, cs.workbook_id, cs.table_id, cs.cell_id, ${actor.userId},
          v.role, v.content, v.fixes
        FROM unnest(
          ${checked.map((m) => m.role)}::text[],
          ${checked.map((m) => m.text)}::text[],
          ${checked.map((m) => jsonb(m.fixes))}::jsonb[],
          ${checked.map((_, index) => index)}::integer[]
        ) AS v(role, content, fixes, position)
        JOIN cell_schemas cs
          ON cs.workspace_id = ${actor.workspaceId} AND cs.workbook_id = ${cell.workbookId}
            AND cs.table_id = ${cell.tableId} AND cs.cell_id = ${cell.cellId}
        WHERE ${actorIsMember(actor, ANY_ROLE)} AND ${liveWorkbook(actor, cell)}
        ORDER BY v.position
        RETURNING id, role, content, fixes, created_at`);
      if (rows.length === 0) return null;
      await tx.query(sql`
        DELETE FROM ai_chat_messages c
        WHERE c.workspace_id = ${actor.workspaceId} AND c.workbook_id = ${cell.workbookId}
          AND c.table_id = ${cell.tableId} AND c.cell_id = ${cell.cellId}
          AND c.user_id = ${actor.userId}
          AND ${actorIsMember(actor, ANY_ROLE)}
          AND c.id NOT IN (
            SELECT k.id FROM ai_chat_messages k
            WHERE k.workspace_id = ${actor.workspaceId} AND k.workbook_id = ${cell.workbookId}
              AND k.table_id = ${cell.tableId} AND k.cell_id = ${cell.cellId}
              AND k.user_id = ${actor.userId}
            ORDER BY k.id DESC
            LIMIT ${maxAiChatMessagesPerCell}
          )`);
      return rows.map(messageOf).sort((a, b) => a.id - b.id);
    });
  },

  /** Deletes the actor's whole chat about the cell (any role, own messages only). */
  deleteCellChat: async (actor: Actor, cell: CellAddress): Promise<number> => {
    const [raw] = await db.query(sql`
      WITH deleted AS (
        DELETE FROM ai_chat_messages c
        WHERE c.workspace_id = ${actor.workspaceId} AND c.workbook_id = ${cell.workbookId}
          AND c.table_id = ${cell.tableId} AND c.cell_id = ${cell.cellId}
          AND c.user_id = ${actor.userId}
          AND ${actorIsMember(actor, ANY_ROLE)}
        RETURNING 1
      )
      SELECT count(*) AS deleted FROM deleted`);
    return raw === undefined ? 0 : DeletedRow.parse(raw).deleted;
  },
});

export type AiChatRepository = ReturnType<typeof createAiChatRepository>;
