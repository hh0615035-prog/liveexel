import { Role, UserId, WorkspaceId, maxNameLength } from '@livetables/contracts';
import { z } from 'zod';
import type { Actor } from '../actor.js';
import type { Database, Queryable } from '../db/database.js';
import { isUniqueViolation } from '../db/errors.js';
import { sql } from '../db/sql.js';

/**
 * Sign-in and sessions. These are the only repository methods without an `Actor`: they are what
 * establishes one. They take an identity the server has verified itself (an ID token checked
 * against the identity provider's keys, or the development login) or the hash of a session
 * token from the cookie, never an ID sent by a client.
 */

/** A verified identity, as the identity provider (or the development login) states it. */
export interface VerifiedIdentity {
  /** Stable user ID derived on the server from issuer and subject (see apps/api). */
  readonly userId: UserId;
  /** Lowercase email address. */
  readonly email: string;
  readonly displayName: string;
  /**
   * The identity provider confirmed the email address (OIDC email_verified). Only confirmed
   * addresses get notification emails (P38); absent: not confirmed (the development login).
   */
  readonly emailVerified?: boolean;
  /** ID for the personal workspace, used only if one has to be created. */
  readonly personalWorkspaceId: WorkspaceId;
}

export type SignInResult =
  | {
      readonly status: 'signed_in';
      readonly actor: Actor;
      /** True when the user and their personal workspace were created just now. */
      readonly firstLogin: boolean;
    }
  /** Every workspace of the user has blocked them. ctor (blocked) is for the security log. */
  | { readonly status: 'blocked'; readonly actor: Actor }
  /** Another account already uses this email address. */
  | { readonly status: 'email_taken' };

export type SessionLookup =
  | { readonly status: 'active'; readonly actor: Actor }
  /** The session is valid, but an admin has blocked the member in its workspace. */
  | { readonly status: 'blocked'; readonly userId: UserId; readonly workspaceId: WorkspaceId };

/** HMAC-SHA256 of a session token, 64 lowercase hex digits. */
export const SessionHash = z.string().regex(/^[0-9a-f]{64}$/);

const MembershipRow = z.object({ workspace_id: WorkspaceId, role: Role, blocked: z.boolean() });
const SessionRow = z.object({
  user_id: UserId,
  workspace_id: WorkspaceId,
  role: Role,
  blocked: z.boolean(),
});

/** The display name as stored: trimmed, at most maxNameLength characters, never empty. */
const storedName = (name: string, fallback: string): string =>
  (name.trim() === '' ? fallback : name.trim()).slice(0, maxNameLength);

/** Creates a workspace with the user as its admin. */
const createPersonalWorkspace = async (
  tx: Queryable,
  identity: VerifiedIdentity,
  name: string,
): Promise<void> => {
  await tx.query(sql`
    INSERT INTO workspaces (id, name) VALUES (${identity.personalWorkspaceId}, ${name})`);
  await tx.query(sql`
    INSERT INTO members (workspace_id, user_id, role)
    VALUES (${identity.personalWorkspaceId}, ${identity.userId}, 'admin')`);
};

export const createAuthRepository = (db: Database) => ({
  /**
   * Signs a verified identity in. On first login it creates the user and a personal workspace
   * (named after the user) where they are admin. Returns the actor for the session: the user's
   * oldest unblocked membership.
   */
  signIn: async (identity: VerifiedIdentity): Promise<SignInResult> => {
    const email = identity.email.toLowerCase();
    const name = storedName(identity.displayName, email);
    try {
      return await db.transaction(async (tx): Promise<SignInResult> => {
        const created = await tx.query(sql`
          INSERT INTO users (id, email, display_name) VALUES (${identity.userId}, ${email}, ${name})
          ON CONFLICT (id) DO NOTHING
          RETURNING id`);
        const firstLogin = created.length > 0;
        if (firstLogin) await createPersonalWorkspace(tx, identity, name);
        // Confirmed once, the address stays confirmed (it never changes on sign-in).
        if (identity.emailVerified === true) {
          await tx.query(sql`
            UPDATE users SET email_confirmed_at = now()
            WHERE id = ${identity.userId} AND email = ${email} AND email_confirmed_at IS NULL`);
        }

        const memberships = (
          await tx.query(sql`
            SELECT m.workspace_id, m.role, m.blocked_at IS NOT NULL AS blocked
            FROM members m
            WHERE m.user_id = ${identity.userId}
            ORDER BY m.blocked_at IS NOT NULL, m.created_at, m.workspace_id`)
        ).map((raw) => MembershipRow.parse(raw));

        let membership = memberships[0];
        if (membership === undefined) {
          // A returning user who was removed from every workspace gets a new personal one.
          await createPersonalWorkspace(tx, identity, name);
          membership = {
            workspace_id: identity.personalWorkspaceId,
            role: 'admin',
            blocked: false,
          };
        }
        if (membership.blocked) {
          return {
            status: 'blocked',
            actor: {
              userId: identity.userId,
              workspaceId: membership.workspace_id,
              role: membership.role,
            },
          };
        }
        return {
          status: 'signed_in',
          actor: {
            userId: identity.userId,
            workspaceId: membership.workspace_id,
            role: membership.role,
          },
          firstLogin,
        };
      });
    } catch (error) {
      if (isUniqueViolation(error, 'users_email_key')) return { status: 'email_taken' };
      throw error;
    }
  },

  /**
   * Stores a new session for an unblocked member, valid for `lifetimeSeconds` (a positive whole
   * number). The user's expired sessions are removed at the same time.
   */
  createSession: async (
    tokenHash: string,
    actor: Actor,
    lifetimeSeconds: number,
  ): Promise<boolean> => {
    const id = SessionHash.parse(tokenHash);
    if (!Number.isSafeInteger(lifetimeSeconds) || lifetimeSeconds <= 0) {
      throw new RangeError('lifetimeSeconds must be a positive whole number');
    }
    await db.query(sql`
      DELETE FROM sessions s WHERE s.user_id = ${actor.userId} AND s.expires_at <= now()`);
    const rows = await db.query(sql`
      INSERT INTO sessions (id, user_id, workspace_id, expires_at)
      SELECT ${id}, m.user_id, m.workspace_id, now() + make_interval(secs => ${lifetimeSeconds})
      FROM members m
      WHERE m.workspace_id = ${actor.workspaceId} AND m.user_id = ${actor.userId}
        AND m.blocked_at IS NULL
      RETURNING id`);
    return rows.length > 0;
  },

  /**
   * The actor of an unexpired session, with the role the database holds now (so role changes
   * and blocks apply on the very next request). Null for unknown or expired sessions.
   */
  findSession: async (tokenHash: string): Promise<SessionLookup | null> => {
    const id = SessionHash.safeParse(tokenHash);
    if (!id.success) return null;
    const [raw] = await db.query(sql`
      SELECT s.user_id, s.workspace_id, m.role, m.blocked_at IS NOT NULL AS blocked
      FROM sessions s
      JOIN members m ON m.workspace_id = s.workspace_id AND m.user_id = s.user_id
      WHERE s.id = ${id.data} AND s.expires_at > now()`);
    if (raw === undefined) return null;
    const row = SessionRow.parse(raw);
    if (row.blocked) {
      return { status: 'blocked', userId: row.user_id, workspaceId: row.workspace_id };
    }
    return {
      status: 'active',
      actor: { userId: row.user_id, workspaceId: row.workspace_id, role: row.role },
    };
  },

  /** Ends a session (logout). Unknown sessions are ignored. */
  deleteSession: async (tokenHash: string): Promise<void> => {
    const id = SessionHash.safeParse(tokenHash);
    if (!id.success) return;
    await db.query(sql`DELETE FROM sessions WHERE id = ${id.data}`);
  },
});

export type AuthRepository = ReturnType<typeof createAuthRepository>;
