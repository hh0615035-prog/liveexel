import { Role, UserId, WorkspaceId } from '@livetables/contracts';
import { z } from 'zod';
import { ANY_ROLE, actorIsMember, type Actor } from '../actor.js';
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
}

export interface CurrentUser {
  readonly id: UserId;
  readonly email: string;
  readonly displayName: string;
}

const WorkspaceRow = z.object({ id: WorkspaceId, name: z.string() });
const MemberRow = z.object({ user_id: UserId, display_name: z.string(), role: Role });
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
      SELECT m.user_id, u.display_name, m.role
      FROM members m
      JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = ${actor.workspaceId} AND ${actorIsMember(actor, ANY_ROLE)}
      ORDER BY u.display_name, m.user_id`);
    return rows.map((raw) => {
      const row = MemberRow.parse(raw);
      return { userId: row.user_id, displayName: row.display_name, role: row.role };
    });
  },
});

export type WorkspaceRepository = ReturnType<typeof createWorkspaceRepository>;
