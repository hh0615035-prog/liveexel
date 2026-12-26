// Public view links of workbooks and tables (public_links, P40), with the count of their abuse
// reports (abuse_reports). The token itself never reaches this repository: callers pass its
// SHA-256 (64 hex digits; see apps/api). Admins create and revoke links; any member may list the
// links of a workbook (never their tokens). Viewing a link and reporting it do not go through
// here: see public-view.ts.
import {
  PublicLinkId,
  TableId,
  WorkbookId,
  maxPublicLinksPerWorkbook,
} from '@livetables/contracts';
import { z } from 'zod';
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database, Queryable } from '../db/database.js';
import { sql } from '../db/sql.js';

/** What may be listed about a public link: never the token or its hash. */
export interface PublicLinkInfo {
  readonly id: PublicLinkId;
  readonly workbookId: WorkbookId;
  /** Null: the whole workbook. */
  readonly tableId: TableId | null;
  readonly createdAt: Date;
  /** Null: until revoked. */
  readonly expiresAt: Date | null;
  /** When abuse reports disabled it; null while not disabled. */
  readonly disabledAt: Date | null;
  /** When it was revoked; null while not revoked. */
  readonly revokedAt: Date | null;
  /** Abuse reports received (one per visitor). */
  readonly reports: number;
}

export interface CreatePublicLinkInput {
  readonly id: PublicLinkId;
  readonly workbookId: WorkbookId;
  /** Null: the whole workbook. */
  readonly tableId: TableId | null;
  /** Null: until revoked. Must be later than now (the database refuses it otherwise). */
  readonly expiresAt: Date | null;
  /** SHA-256 of the token, 64 lowercase hex digits. */
  readonly tokenHash: string;
}

export type CreatePublicLinkResult =
  | { readonly status: 'created'; readonly link: PublicLinkInfo }
  /** A link with this id exists already (a retried create): nothing changed. */
  | { readonly status: 'id_taken'; readonly link: PublicLinkInfo }
  | { readonly status: 'forbidden' }
  /** The workbook is gone, or it has no table `tableId`. */
  | { readonly status: 'not_found' }
  /** The workbook has maxPublicLinksPerWorkbook links that are not revoked already. */
  | { readonly status: 'too_many' };

export type RevokePublicLinkResult =
  | { readonly status: 'revoked'; readonly link: PublicLinkInfo }
  | { readonly status: 'forbidden' }
  | { readonly status: 'not_found' };

const HASH = /^[0-9a-f]{64}$/;

const InfoRow = z.object({
  id: PublicLinkId,
  workbook_id: WorkbookId,
  table_id: TableId.nullable(),
  created_at: z.date(),
  expires_at: z.date().nullable(),
  disabled_at: z.date().nullable(),
  revoked_at: z.date().nullable(),
  reports: z.coerce.number().int().min(0),
});
const CountRow = z.object({ links: z.coerce.number().int() });

const infoOf = (raw: unknown): PublicLinkInfo => {
  const row = InfoRow.parse(raw);
  return {
    id: row.id,
    workbookId: row.workbook_id,
    tableId: row.table_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    disabledAt: row.disabled_at,
    revokedAt: row.revoked_at,
    reports: row.reports,
  };
};

/** The columns of a link, with its report count (reports of the same workspace only). */
const COLUMNS = sql`pl.id, pl.workbook_id, pl.table_id, pl.created_at, pl.expires_at,
  pl.disabled_at, pl.revoked_at,
  (SELECT count(*) FROM abuse_reports ar
    WHERE ar.workspace_id = pl.workspace_id AND ar.link_id = pl.id) AS reports`;

/** One link of the actor's workspace by id, revoked or not. */
const findLink = async (
  tx: Queryable,
  actor: Actor,
  id: PublicLinkId,
): Promise<PublicLinkInfo | null> => {
  const [raw] = await tx.query(sql`
    SELECT ${COLUMNS} FROM public_links pl
    WHERE pl.workspace_id = ${actor.workspaceId} AND pl.id = ${id}
      AND ${actorIsMember(actor, ANY_ROLE)}`);
  return raw === undefined ? null : infoOf(raw);
};

export const createPublicLinkRepository = (db: Database) => ({
  /**
   * Stores a new link to a workbook (or one of its tables) of the actor's workspace; never
   * replaces one. A retried create (same id) changes nothing and returns the link. Admins only;
   * at most maxPublicLinksPerWorkbook links that are not revoked per workbook.
   */
  createPublicLink: async (
    actor: Actor,
    input: CreatePublicLinkInput,
  ): Promise<CreatePublicLinkResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    if (!HASH.test(input.tokenHash)) throw new TypeError('token hash must be 64 hex digits');
    return db.transaction(async (tx) => {
      const existing = await findLink(tx, actor, input.id);
      if (existing !== null) return { status: 'id_taken', link: existing };
      // The workbook, locked so concurrent creates count each other's links.
      const [workbook] = await tx.query(sql`
        SELECT w.id FROM workbooks w
        WHERE w.workspace_id = ${actor.workspaceId} AND w.id = ${input.workbookId}
          AND w.deleted_at IS NULL AND ${actorIsMember(actor, ADMIN_ROLES)}
        FOR UPDATE OF w`);
      if (workbook === undefined) return { status: 'not_found' };
      if (input.tableId !== null) {
        const [table] = await tx.query(sql`
          SELECT t.id FROM tables t
          WHERE t.workspace_id = ${actor.workspaceId} AND t.workbook_id = ${input.workbookId}
            AND t.id = ${input.tableId} AND ${actorIsMember(actor, ADMIN_ROLES)}`);
        if (table === undefined) return { status: 'not_found' };
      }
      const [count] = await tx.query(sql`
        SELECT count(*) AS links FROM public_links pl
        WHERE pl.workspace_id = ${actor.workspaceId} AND pl.workbook_id = ${input.workbookId}
          AND pl.revoked_at IS NULL AND ${actorIsMember(actor, ADMIN_ROLES)}`);
      if (CountRow.parse(count).links >= maxPublicLinksPerWorkbook) return { status: 'too_many' };
      const [raw] = await tx.query(sql`
        INSERT INTO public_links AS pl
          (workspace_id, id, workbook_id, table_id, token_hash, created_by, expires_at)
        SELECT ${actor.workspaceId}, ${input.id}, ${input.workbookId}, ${input.tableId},
          ${input.tokenHash}, ${actor.userId}, ${input.expiresAt}
        WHERE ${actorIsMember(actor, ADMIN_ROLES)}
        ON CONFLICT (workspace_id, id) DO NOTHING
        RETURNING ${COLUMNS}`);
      if (raw !== undefined) return { status: 'created', link: infoOf(raw) };
      const raced = await findLink(tx, actor, input.id);
      return raced === null ? { status: 'forbidden' } : { status: 'id_taken', link: raced };
    });
  },

  /**
   * The links of a workbook of the actor's workspace that are not revoked (working, expired or
   * disabled), newest first. Any member.
   */
  listPublicLinks: async (actor: Actor, workbookId: WorkbookId): Promise<PublicLinkInfo[]> => {
    const rows = await db.query(sql`
      SELECT ${COLUMNS} FROM public_links pl
      JOIN workbooks w ON w.workspace_id = pl.workspace_id AND w.id = pl.workbook_id
      WHERE pl.workspace_id = ${actor.workspaceId} AND pl.workbook_id = ${workbookId}
        AND pl.revoked_at IS NULL AND w.deleted_at IS NULL
        AND ${actorIsMember(actor, ANY_ROLE)}
      ORDER BY pl.created_at DESC, pl.id`);
    return rows.map(infoOf);
  },

  /**
   * Revokes a link of a workbook of the actor's workspace: it answers like an unknown link from
   * now on. Revoking a revoked link changes nothing. Admins only.
   */
  revokePublicLink: async (
    actor: Actor,
    workbookId: WorkbookId,
    id: PublicLinkId,
  ): Promise<RevokePublicLinkResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    const [raw] = await db.query(sql`
      UPDATE public_links pl SET revoked_at = COALESCE(pl.revoked_at, now()),
        revoked_by = COALESCE(pl.revoked_by, ${actor.userId})
      WHERE pl.workspace_id = ${actor.workspaceId} AND pl.workbook_id = ${workbookId}
        AND pl.id = ${id} AND ${actorIsMember(actor, ADMIN_ROLES)}
      RETURNING ${COLUMNS}`);
    return raw === undefined ? { status: 'not_found' } : { status: 'revoked', link: infoOf(raw) };
  },
});

export type PublicLinkRepository = ReturnType<typeof createPublicLinkRepository>;
