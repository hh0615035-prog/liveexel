// Invitations to join a workspace (P39), seen from the actor. Admins invite, list and revoke the
// invitations of their own workspace. Accepting is done by the invited person: the actor is
// their own signed-in account (in whatever workspace their session works), the invitation is
// found by the hash of the token from the emailed link, and it must name the account's email
// address. The emails themselves are sent by the worker (invitation-delivery.ts).
import {
  InvitationEmailStatus,
  InvitationId,
  InvitationStatus,
  Role,
  WorkspaceId,
  invitationExpiryHours,
  invitationsPerWorkspacePerDay,
  maxInvitationsListed,
  type EmailLocale,
} from '@livetables/contracts';
import { z } from 'zod';
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database, Queryable } from '../db/database.js';
import { sql } from '../db/sql.js';

/** An open invitation as admins see it. Never the token. */
export interface InvitationInfo {
  readonly id: InvitationId;
  /** The invited address. Personal data: never log it. */
  readonly email: string;
  readonly role: Role;
  readonly status: InvitationStatus;
  readonly emailStatus: InvitationEmailStatus;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export interface NewInvitation {
  readonly id: InvitationId;
  readonly email: string;
  readonly role: Role;
  /** The language of the email. */
  readonly locale: EmailLocale;
}

export type CreateInvitationResult =
  | { readonly status: 'created'; readonly invitation: InvitationInfo }
  /** The actor is not an (unblocked) admin of the workspace. */
  | { readonly status: 'forbidden' }
  /** The address belongs to a member of the workspace already. */
  | { readonly status: 'already_member' }
  /** The address has an open invitation whose link still works. */
  | { readonly status: 'already_invited' }
  /** The workspace made invitationsPerWorkspacePerDay invitations in the last 24 hours. */
  | { readonly status: 'daily_cap' };

export type RevokeInvitationResult =
  | { readonly status: 'revoked'; readonly email: string }
  /** Revoked before. */
  | { readonly status: 'unchanged' }
  | { readonly status: 'forbidden' }
  | { readonly status: 'not_found' }
  /** Accepted already: the member stays (block them instead). */
  | { readonly status: 'accepted' };

export type AcceptInvitationResult =
  | {
      readonly status: 'accepted';
      /** The account in the invitation's workspace, with its role there. */
      readonly actor: Actor;
      readonly invitationId: InvitationId;
      /** Accepted by this account before (a retry). */
      readonly again: boolean;
    }
  /** Unknown token, revoked, or accepted by someone else. */
  | { readonly status: 'not_found' }
  | { readonly status: 'expired' }
  /** The invitation names another email address than the signed-in account's. */
  | { readonly status: 'wrong_account' }
  /** The account is a blocked member of that workspace. */
  | { readonly status: 'blocked' };

const HASH = /^[0-9a-f]{64}$/;

const InfoRow = z.object({
  id: InvitationId,
  email: z.string(),
  role: Role,
  status: InvitationStatus,
  email_status: InvitationEmailStatus,
  created_at: z.date(),
  expires_at: z.date(),
});
const OkRow = z.object({ ok: z.boolean() });
const CountRow = z.object({ n: z.coerce.number().int() });
const RevokeRow = z.object({ email: z.string(), accepted: z.boolean(), revoked: z.boolean() });
const AcceptRow = z.object({
  workspace_id: WorkspaceId,
  id: InvitationId,
  email: z.string(),
  role: Role,
  accepted_by: z.string().nullable(),
  accepted: z.boolean(),
  revoked: z.boolean(),
  expired: z.boolean(),
  account_email: z.string(),
  member_role: Role.nullable(),
  member_blocked: z.boolean().nullable(),
});

/** The columns of InfoRow, for invitations aliased `i`. */
const INFO_COLUMNS = sql`
  i.id, i.email, i.role,
  CASE WHEN i.expires_at > now() THEN 'pending' ELSE 'expired' END AS status,
  i.email_status, i.created_at, i.expires_at`;

const infoOf = (raw: unknown): InvitationInfo => {
  const row = InfoRow.parse(raw);
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: row.status,
    emailStatus: row.email_status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
};

/** Whether the actor is an unblocked admin of their workspace (for not_found vs forbidden). */
const isAdmin = async (tx: Queryable, actor: Actor): Promise<boolean> => {
  const [check] = await tx.query(sql`SELECT ${actorIsMember(actor, ADMIN_ROLES)} AS ok`);
  return check !== undefined && OkRow.parse(check).ok;
};

export const createInvitationRepository = (db: Database) => ({
  /**
   * Invites an email address to the actor's workspace (admins only). Refused for an address of a
   * member, an address with an open invitation whose link still works, and past the daily cap.
   * The link works for invitationExpiryHours; the worker sends the email.
   */
  createInvitation: async (actor: Actor, input: NewInvitation): Promise<CreateInvitationResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    const email = input.email.trim().toLowerCase();
    return db.transaction(async (tx): Promise<CreateInvitationResult> => {
      // Locking the workspace serializes its invitations (the open-invitation check and the cap).
      const locked = await tx.query(sql`
        SELECT w.id FROM workspaces w
        WHERE w.id = ${actor.workspaceId} AND ${actorIsMember(actor, ADMIN_ROLES)}
        FOR UPDATE OF w`);
      if (locked.length === 0) return { status: 'forbidden' };
      const member = await tx.query(sql`
        SELECT 1 FROM members target
        JOIN users u ON u.id = target.user_id
        WHERE target.workspace_id = ${actor.workspaceId} AND u.email = ${email}
          AND ${actorIsMember(actor, ADMIN_ROLES)}`);
      if (member.length > 0) return { status: 'already_member' };
      const open = await tx.query(sql`
        SELECT 1 FROM invitations i
        WHERE i.workspace_id = ${actor.workspaceId} AND i.email = ${email}
          AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
          AND ${actorIsMember(actor, ADMIN_ROLES)}`);
      if (open.length > 0) return { status: 'already_invited' };
      const [today] = await tx.query(sql`
        SELECT count(*) AS n FROM invitations i
        WHERE i.workspace_id = ${actor.workspaceId} AND i.created_at > now() - interval '1 day'
          AND ${actorIsMember(actor, ADMIN_ROLES)}`);
      if (today !== undefined && CountRow.parse(today).n >= invitationsPerWorkspacePerDay) {
        return { status: 'daily_cap' };
      }
      const [inserted] = await tx.query(sql`
        INSERT INTO invitations AS i (workspace_id, id, email, role, locale, invited_by, expires_at)
        SELECT ${actor.workspaceId}, ${input.id}, ${email}, ${input.role}, ${input.locale},
          ${actor.userId}, now() + make_interval(hours => ${invitationExpiryHours})
        WHERE ${actorIsMember(actor, ADMIN_ROLES)}
        RETURNING ${INFO_COLUMNS}`);
      if (inserted === undefined) return { status: 'forbidden' };
      return { status: 'created', invitation: infoOf(inserted) };
    });
  },

  /**
   * The open invitations (not accepted or revoked) of the actor's workspace, newest first, at
   * most maxInvitationsListed. Admins only: others get none (addresses are personal data).
   */
  listInvitations: async (actor: Actor): Promise<InvitationInfo[]> => {
    if (!hasRole(actor, ADMIN_ROLES)) return [];
    const rows = await db.query(sql`
      SELECT ${INFO_COLUMNS}
      FROM invitations i
      WHERE i.workspace_id = ${actor.workspaceId}
        AND i.accepted_at IS NULL AND i.revoked_at IS NULL
        AND ${actorIsMember(actor, ADMIN_ROLES)}
      ORDER BY i.created_at DESC, i.id
      LIMIT ${maxInvitationsListed}`);
    return rows.map(infoOf);
  },

  /** Revokes an open invitation of the actor's workspace (admins only): its link stops working. */
  revokeInvitation: async (actor: Actor, id: InvitationId): Promise<RevokeInvitationResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    return db.transaction(async (tx): Promise<RevokeInvitationResult> => {
      const [raw] = await tx.query(sql`
        SELECT i.email, i.accepted_at IS NOT NULL AS accepted, i.revoked_at IS NOT NULL AS revoked
        FROM invitations i
        WHERE i.workspace_id = ${actor.workspaceId} AND i.id = ${id}
          AND ${actorIsMember(actor, ADMIN_ROLES)}
        FOR UPDATE OF i`);
      if (raw === undefined) {
        return (await isAdmin(tx, actor)) ? { status: 'not_found' } : { status: 'forbidden' };
      }
      const row = RevokeRow.parse(raw);
      if (row.accepted) return { status: 'accepted' };
      if (row.revoked) return { status: 'unchanged' };
      await tx.query(sql`
        UPDATE invitations i
        SET revoked_at = now(), revoked_by = ${actor.userId}, token_hash = NULL
        WHERE i.workspace_id = ${actor.workspaceId} AND i.id = ${id}
          AND ${actorIsMember(actor, ADMIN_ROLES)}`);
      return { status: 'revoked', email: row.email };
    });
  },

  /**
   * Accepts the invitation whose token has SHA-256 `tokenHash`, for the actor's own account: it
   * must still be open, unexpired and name the account's email address. The account becomes a
   * member of the invitation's workspace with its role (an existing member keeps their role).
   * Accepting again by the same account answers the same.
   */
  acceptInvitation: async (actor: Actor, tokenHash: string): Promise<AcceptInvitationResult> => {
    if (!HASH.test(tokenHash)) return { status: 'not_found' };
    return db.transaction(async (tx): Promise<AcceptInvitationResult> => {
      const [raw] = await tx.query(sql`
        SELECT i.workspace_id, i.id, i.email, i.role, i.accepted_by,
          i.accepted_at IS NOT NULL AS accepted, i.revoked_at IS NOT NULL AS revoked,
          i.expires_at <= now() AS expired, u.email AS account_email,
          target.role AS member_role, target.blocked_at IS NOT NULL AS member_blocked
        FROM invitations i
        JOIN users u ON u.id = ${actor.userId}
        LEFT JOIN members target
          ON target.workspace_id = i.workspace_id AND target.user_id = ${actor.userId}
        WHERE i.token_hash = ${tokenHash} AND ${actorIsMember(actor, ANY_ROLE)}
        FOR UPDATE OF i`);
      if (raw === undefined) return { status: 'not_found' };
      const row = AcceptRow.parse(raw);
      const accepted = (role: Role, again: boolean): AcceptInvitationResult => ({
        status: 'accepted',
        actor: { userId: actor.userId, workspaceId: row.workspace_id, role },
        invitationId: row.id,
        again,
      });
      if (row.revoked) return { status: 'not_found' };
      if (row.accepted) {
        if (row.accepted_by !== actor.userId || row.member_role === null) {
          return { status: 'not_found' };
        }
        return row.member_blocked === true
          ? { status: 'blocked' }
          : accepted(row.member_role, true);
      }
      if (row.expired) return { status: 'expired' };
      if (row.account_email !== row.email) return { status: 'wrong_account' };
      if (row.member_blocked === true) return { status: 'blocked' };
      let role: Role = row.member_role ?? row.role;
      if (row.member_role === null) {
        const [inserted] = await tx.query(sql`
          INSERT INTO members AS target (workspace_id, user_id, role)
          SELECT ${row.workspace_id}, ${actor.userId}, ${row.role}
          WHERE ${actorIsMember(actor, ANY_ROLE)}
          ON CONFLICT (workspace_id, user_id) DO NOTHING
          RETURNING target.role`);
        if (inserted === undefined) return { status: 'not_found' };
        role = row.role;
      }
      await tx.query(sql`
        UPDATE invitations i SET accepted_at = now(), accepted_by = ${actor.userId}
        WHERE i.workspace_id = ${row.workspace_id} AND i.id = ${row.id}
          AND ${actorIsMember(actor, ANY_ROLE)}`);
      return accepted(role, false);
    });
  },
});

export type InvitationRepository = ReturnType<typeof createInvitationRepository>;
