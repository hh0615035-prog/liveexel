import { Role, UserId, WorkspaceId } from '@livetables/contracts';
import { z } from 'zod';
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { sql } from '../db/sql.js';

export interface Workspace {
  readonly id: WorkspaceId;
  readonly name: string;
}

/** A member as other members see them: no email address. */
export interface Member {
  readonly userId: UserId;
  readonly displayName: string;
  readonly role: Role;
  /** Blocked by an admin: refused on every request until unblocked. */
  readonly blocked: boolean;
}

export type ChangeRoleResult =
  | { readonly status: 'changed'; readonly previousRole: Role; readonly role: Role }
  | { readonly status: 'unchanged' }
  /** The actor is not an (unblocked) admin of the workspace. */
  | { readonly status: 'forbidden' }
  /** No such member in the actor's workspace. */
  | { readonly status: 'not_found' }
  /** The change would leave the workspace without an unblocked admin. */
  | { readonly status: 'last_admin' };

export type BlockResult =
  | { readonly status: 'blocked' }
  | { readonly status: 'unblocked' }
  | { readonly status: 'unchanged' }
  | { readonly status: 'forbidden' }
  | { readonly status: 'not_found' }
  /** Admins cannot block or unblock themselves. */
  | { readonly status: 'self' };

export interface CurrentUser {
  readonly id: UserId;
  readonly email: string;
  readonly displayName: string;
}

const WorkspaceRow = z.object({ id: WorkspaceId, name: z.string() });
const MemberRow = z.object({
  user_id: UserId,
  display_name: z.string(),
  role: Role,
  blocked: z.boolean(),
});
const RoleRow = z.object({ user_id: z.string(), role: Role, blocked: z.boolean() });
const OkRow = z.object({ ok: z.boolean() });
const UserRow = z.object({ id: UserId, email: z.string(), display_name: z.string() });

/**
 * Users, workspaces and members, seen from the actor: their own account, their own workspace and
 * its members. Nothing of another workspace is ever returned.
 */
export const createWorkspaceRepository = (db: Database) => ({
  /** The actor's own account, while they are still a member of their workspace. */
  getCurrentUser: async (actor: Actor): Promise<CurrentUser | null> => {
    const [raw] = await db.query(sql`
      SELECT u.id, u.email, u.display_name
      FROM users u
      WHERE u.id = ${actor.userId} AND ${actorIsMember(actor, ANY_ROLE)}`);
    if (raw === undefined) return null;
    const row = UserRow.parse(raw);
    return { id: row.id, email: row.email, displayName: row.display_name };
  },

  /** The actor's workspace. */
  getWorkspace: async (actor: Actor): Promise<Workspace | null> => {
    const [raw] = await db.query(sql`
      SELECT ws.id, ws.name
      FROM workspaces ws
      WHERE ws.id = ${actor.workspaceId} AND ${actorIsMember(actor, ANY_ROLE)}`);
    return raw === undefined ? null : WorkspaceRow.parse(raw);
  },

  /** The members of the actor's workspace, by display name. */
  listMembers: async (actor: Actor): Promise<Member[]> => {
    const rows = await db.query(sql`
      SELECT m.user_id, u.display_name, m.role, m.blocked_at IS NOT NULL AS blocked
      FROM members m
      JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = ${actor.workspaceId} AND ${actorIsMember(actor, ANY_ROLE)}
      ORDER BY u.display_name, m.user_id`);
    return rows.map((raw) => {
      const row = MemberRow.parse(raw);
      return {
        userId: row.user_id,
        displayName: row.display_name,
        role: row.role,
        blocked: row.blocked,
      };
    });
  },

  /**
   * Gives a member of the actor's workspace another role. Admins only. Refused when it would
   * leave the workspace without an unblocked admin (an admin may step down if another remains).
   */
  changeMemberRole: async (actor: Actor, userId: UserId, role: Role): Promise<ChangeRoleResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    return db.transaction(async (tx): Promise<ChangeRoleResult> => {
      // Locks the workspace's member rows, so two changes cannot both remove the last admin.
      const rows = await tx.query(sql`
        SELECT target.user_id, target.role, target.blocked_at IS NOT NULL AS blocked
        FROM members target
        WHERE target.workspace_id = ${actor.workspaceId} AND ${actorIsMember(actor, ADMIN_ROLES)}
        ORDER BY target.user_id
        FOR UPDATE`);
      if (rows.length === 0) return { status: 'forbidden' };
      const members = rows.map((raw) => RoleRow.parse(raw));
      const member = members.find((m) => m.user_id === userId);
      if (member === undefined) return { status: 'not_found' };
      if (member.role === role) return { status: 'unchanged' };
      const otherAdmins = members.filter(
        (m) => m.user_id !== userId && m.role === 'admin' && !m.blocked,
      );
      if (member.role === 'admin' && otherAdmins.length === 0) return { status: 'last_admin' };
      await tx.query(sql`
        UPDATE members target SET role = ${role}
        WHERE target.workspace_id = ${actor.workspaceId} AND target.user_id = ${userId}
          AND ${actorIsMember(actor, ADMIN_ROLES)}`);
      return { status: 'changed', previousRole: member.role, role };
    });
  },

  /**
   * Blocks or unblocks a member of the actor's workspace. Admins only, never themselves. A
   * blocked member is refused on every request; blocking also ends their sessions there.
   */
  setMemberBlocked: async (
    actor: Actor,
    userId: UserId,
    blocked: boolean,
  ): Promise<BlockResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    if (userId === actor.userId) return { status: 'self' };
    return db.transaction(async (tx): Promise<BlockResult> => {
      const [raw] = await tx.query(sql`
        SELECT target.user_id, target.role, target.blocked_at IS NOT NULL AS blocked
        FROM members target
        WHERE target.workspace_id = ${actor.workspaceId} AND target.user_id = ${userId}
          AND ${actorIsMember(actor, ADMIN_ROLES)}
        FOR UPDATE`);
      if (raw === undefined) {
        const [check] = await tx.query(sql`SELECT ${actorIsMember(actor, ADMIN_ROLES)} AS ok`);
        const isAdmin = check !== undefined && OkRow.parse(check).ok;
        return isAdmin ? { status: 'not_found' } : { status: 'forbidden' };
      }
      if (RoleRow.parse(raw).blocked === blocked) return { status: 'unchanged' };
      await tx.query(sql`
        UPDATE members target
        SET blocked_at = CASE WHEN ${blocked} THEN now() END,
          blocked_by = CASE WHEN ${blocked} THEN ${actor.userId} END
        WHERE target.workspace_id = ${actor.workspaceId} AND target.user_id = ${userId}
          AND ${actorIsMember(actor, ADMIN_ROLES)}`);
      if (blocked) {
        await tx.query(sql`
          DELETE FROM sessions s
          WHERE s.workspace_id = ${actor.workspaceId} AND s.user_id = ${userId}
            AND ${actorIsMember(actor, ADMIN_ROLES)}`);
      }
      return { status: blocked ? 'blocked' : 'unblocked' };
    });
  },
});

export type WorkspaceRepository = ReturnType<typeof createWorkspaceRepository>;
