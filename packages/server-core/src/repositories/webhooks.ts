// Incoming webhook tokens of live cells (webhook_tokens, P37). The token itself never reaches
// this repository: callers pass its hash (HMAC-SHA256, 64 hex digits; see apps/api). Admins
// create and revoke tokens; any member may list a cell's active tokens (metadata only).
// Requests to /hooks/<token> do not go through here: see webhook-delivery.ts.
import {
  CellId,
  TableId,
  WebhookId,
  WorkbookId,
  maxWebhookTokensPerCell,
} from '@livetables/contracts';
import { z } from 'zod';
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database, Queryable } from '../db/database.js';
import { sql } from '../db/sql.js';

/** What may be listed about a webhook token: never the token or its hash. */
export interface WebhookTokenInfo {
  readonly id: WebhookId;
  readonly workbookId: WorkbookId;
  readonly tableId: TableId;
  readonly cellId: CellId;
  readonly createdAt: Date;
  /** When a request with this token last asked for a run; null when never. */
  readonly lastUsedAt: Date | null;
  /** When it was revoked; null while active. */
  readonly revokedAt: Date | null;
}

export interface CreateWebhookTokenInput {
  readonly id: WebhookId;
  readonly workbookId: WorkbookId;
  readonly cellId: CellId;
  /** HMAC-SHA256 of the token, 64 lowercase hex digits. */
  readonly tokenHash: string;
}

export type CreateWebhookTokenResult =
  | { readonly status: 'created'; readonly webhook: WebhookTokenInfo }
  /** A token with this id exists already (a retried create): nothing changed. */
  | { readonly status: 'id_taken'; readonly webhook: WebhookTokenInfo }
  | { readonly status: 'forbidden' }
  /** The workbook is gone, or the cell has no schema (it is no live cell). */
  | { readonly status: 'not_found' }
  /** The cell has maxWebhookTokensPerCell active tokens already. */
  | { readonly status: 'too_many' };

export type RevokeWebhookTokenResult =
  | { readonly status: 'revoked'; readonly webhook: WebhookTokenInfo }
  | { readonly status: 'forbidden' }
  | { readonly status: 'not_found' };

const HASH = /^[0-9a-f]{64}$/;

const InfoRow = z.object({
  id: WebhookId,
  workbook_id: WorkbookId,
  table_id: TableId,
  cell_id: CellId,
  created_at: z.date(),
  last_used_at: z.date().nullable(),
  revoked_at: z.date().nullable(),
});
const TableRow = z.object({ table_id: TableId });
const CountRow = z.object({ active: z.coerce.number().int() });

const infoOf = (raw: unknown): WebhookTokenInfo => {
  const row = InfoRow.parse(raw);
  return {
    id: row.id,
    workbookId: row.workbook_id,
    tableId: row.table_id,
    cellId: row.cell_id,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
};

const COLUMNS = sql`wt.id, wt.workbook_id, wt.table_id, wt.cell_id, wt.created_at, wt.last_used_at,
  wt.revoked_at`;

/** One token of the actor's workspace by id, active or revoked. */
const findToken = async (
  tx: Queryable,
  actor: Actor,
  id: WebhookId,
): Promise<WebhookTokenInfo | null> => {
  const [raw] = await tx.query(sql`
    SELECT ${COLUMNS} FROM webhook_tokens wt
    WHERE wt.workspace_id = ${actor.workspaceId} AND wt.id = ${id}
      AND ${actorIsMember(actor, ANY_ROLE)}`);
  return raw === undefined ? null : infoOf(raw);
};

export const createWebhookRepository = (db: Database) => ({
  /**
   * Stores a new token for a live cell of a workbook of the actor's workspace; never replaces
   * one. A retried create (same id) changes nothing and returns the token's metadata. Admins
   * only; at most maxWebhookTokensPerCell active tokens per cell.
   */
  createWebhookToken: async (
    actor: Actor,
    input: CreateWebhookTokenInput,
  ): Promise<CreateWebhookTokenResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    if (!HASH.test(input.tokenHash)) throw new TypeError('token hash must be 64 hex digits');
    return db.transaction(async (tx) => {
      const existing = await findToken(tx, actor, input.id);
      if (existing !== null) return { status: 'id_taken', webhook: existing };
      // The live cell, locked so concurrent creates count each other's tokens.
      const [target] = await tx.query(sql`
        SELECT cs.table_id FROM cell_schemas cs
        JOIN workbooks w ON w.workspace_id = cs.workspace_id AND w.id = cs.workbook_id
        WHERE cs.workspace_id = ${actor.workspaceId} AND cs.workbook_id = ${input.workbookId}
          AND cs.cell_id = ${input.cellId} AND w.deleted_at IS NULL
          AND ${actorIsMember(actor, ADMIN_ROLES)}
        ORDER BY cs.table_id
        LIMIT 1
        FOR UPDATE OF cs`);
      if (target === undefined) return { status: 'not_found' };
      const tableId = TableRow.parse(target).table_id;
      const [count] = await tx.query(sql`
        SELECT count(*) AS active FROM webhook_tokens wt
        WHERE wt.workspace_id = ${actor.workspaceId} AND wt.workbook_id = ${input.workbookId}
          AND wt.cell_id = ${input.cellId} AND wt.revoked_at IS NULL
          AND ${actorIsMember(actor, ADMIN_ROLES)}`);
      if (CountRow.parse(count).active >= maxWebhookTokensPerCell) return { status: 'too_many' };
      const [raw] = await tx.query(sql`
        INSERT INTO webhook_tokens AS wt
          (workspace_id, id, workbook_id, table_id, cell_id, token_hash, created_by)
        SELECT ${actor.workspaceId}, ${input.id}, ${input.workbookId}, ${tableId},
          ${input.cellId}, ${input.tokenHash}, ${actor.userId}
        WHERE ${actorIsMember(actor, ADMIN_ROLES)}
        ON CONFLICT (workspace_id, id) DO NOTHING
        RETURNING ${COLUMNS}`);
      if (raw !== undefined) return { status: 'created', webhook: infoOf(raw) };
      const raced = await findToken(tx, actor, input.id);
      return raced === null ? { status: 'forbidden' } : { status: 'id_taken', webhook: raced };
    });
  },

  /** The active tokens of a cell of the actor's workspace, oldest first. Any member. */
  listWebhookTokens: async (
    actor: Actor,
    workbookId: WorkbookId,
    cellId: CellId,
  ): Promise<WebhookTokenInfo[]> => {
    const rows = await db.query(sql`
      SELECT ${COLUMNS} FROM webhook_tokens wt
      JOIN workbooks w ON w.workspace_id = wt.workspace_id AND w.id = wt.workbook_id
      WHERE wt.workspace_id = ${actor.workspaceId} AND wt.workbook_id = ${workbookId}
        AND wt.cell_id = ${cellId} AND wt.revoked_at IS NULL AND w.deleted_at IS NULL
        AND ${actorIsMember(actor, ANY_ROLE)}
      ORDER BY wt.created_at, wt.id`);
    return rows.map(infoOf);
  },

  /**
   * Revokes a token of a cell of the actor's workspace: requests with it are refused from now
   * on. Revoking a revoked token changes nothing. Admins only.
   */
  revokeWebhookToken: async (
    actor: Actor,
    workbookId: WorkbookId,
    cellId: CellId,
    id: WebhookId,
  ): Promise<RevokeWebhookTokenResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    const [raw] = await db.query(sql`
      UPDATE webhook_tokens wt SET revoked_at = COALESCE(wt.revoked_at, now())
      WHERE wt.workspace_id = ${actor.workspaceId} AND wt.workbook_id = ${workbookId}
        AND wt.cell_id = ${cellId} AND wt.id = ${id}
        AND ${actorIsMember(actor, ADMIN_ROLES)}
      RETURNING ${COLUMNS}`);
    return raw === undefined
      ? { status: 'not_found' }
      : { status: 'revoked', webhook: infoOf(raw) };
  },
});

export type WebhookRepository = ReturnType<typeof createWebhookRepository>;
