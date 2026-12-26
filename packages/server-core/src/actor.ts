import { Role, UserId, WorkspaceId } from '@livetables/contracts';
import { z } from 'zod';
import { sql, type SqlQuery } from './db/sql.js';

/**
 * Who is acting, and in which workspace with which role. Built by the server from the signed-in
 * session, never from IDs the client sends (AGENTS.md invariant 4). Every repository method takes
 * it as its first argument.
 */
export const Actor = z
  .object({ userId: UserId, workspaceId: WorkspaceId, role: Role })
  .strict()
  .readonly();
export type Actor = z.infer<typeof Actor>;

/** Every role. Reading needs nothing more than membership. */
export const ANY_ROLE: readonly Role[] = Role.options;
/** Roles that may write outside drafts. Viewers never write (AGENTS.md invariant 20). */
export const WRITER_ROLES: readonly Role[] = ['admin', 'member'];
/** Roles whose workbook edits are stored on their own draft instead of main (P41). */
export const DRAFT_ROLES: readonly Role[] = ['member'];
/** Roles that may change the main version of a workbook, secrets and other admin data. */
export const ADMIN_ROLES: readonly Role[] = ['admin'];

/** Whether the actor's role is one of `roles`. Checked before any query runs. */
export const hasRole = (actor: Actor, roles: readonly Role[]): boolean =>
  roles.includes(actor.role);

/**
 * SQL condition, true only when the actor is still an unblocked member of their workspace with
 * one of `roles`, according to the database (not just the session). Every repository query
 * includes it, so ownership, role and blocking are enforced inside the query itself.
 */
export const actorIsMember = (actor: Actor, roles: readonly Role[] = ANY_ROLE): SqlQuery =>
  sql`EXISTS (
    SELECT 1 FROM members m
    WHERE m.workspace_id = ${actor.workspaceId}
      AND m.user_id = ${actor.userId}
      AND m.role = ANY(${roles}::text[])
      AND m.blocked_at IS NULL
  )`;
