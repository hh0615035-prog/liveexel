import { ChangeRoleRequest, UserId, type MemberList } from '@livetables/contracts';
import { ADMIN_ROLES, ANY_ROLE, type BlockResult } from '@livetables/server-core';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../app-env.js';
import type { Guards } from '../auth/guards.js';
import type { AuthStore } from '../auth/store.js';
import { hasIdempotencyKey, readJsonBody } from '../request-body.js';
import { errorResponse, successResponse } from '../respond.js';

export interface MemberRouteDeps {
  readonly store: AuthStore;
  readonly guards: Guards;
}

/**
 * Members of the signed-in workspace:
 * - GET /members: every member (any role).
 * - PUT /members/:userId/role: give a member another role (admins only).
 * - POST /members/:userId/block and /unblock: a blocked member is refused on every request and
 *   their sessions end (admins only, never themselves).
 * Mutations need an Idempotency-Key header. They are idempotent by nature: repeating one leaves
 * the same state and gets the same answer. Changes are written to security_log.
 */
export const registerMemberRoutes = (app: Hono<AppEnv>, { store, guards }: MemberRouteDeps) => {
  /** The `:userId` path parameter, when it is a valid ID. */
  const targetOf = (c: Context<AppEnv>): UserId | null => {
    const parsed = UserId.safeParse(c.req.param('userId'));
    return parsed.success ? parsed.data : null;
  };

  app.get('/members', guards.requireRole(ANY_ROLE), async (c) => {
    const list: MemberList = { members: await store.listMembers(c.get('actor')) };
    return successResponse(c, list);
  });

  app.put('/members/:userId/role', guards.requireRole(ADMIN_ROLES), async (c) => {
    if (!hasIdempotencyKey(c)) {
      return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
    }
    const userId = targetOf(c);
    const body = await readJsonBody(c, ChangeRoleRequest);
    if (userId === null || body === null)
      return errorResponse(c, 'VALIDATION', 'errors.validation');
    const actor = c.get('actor');
    const result = await store.changeMemberRole(actor, userId, body.role);
    switch (result.status) {
      case 'changed':
        await store.logSecurityEvent(actor, 'member.role_changed', {
          member: userId,
          from: result.previousRole,
          to: result.role,
        });
        return successResponse(c, { userId, role: body.role });
      case 'unchanged':
        return successResponse(c, { userId, role: body.role });
      case 'forbidden':
        return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
      case 'not_found':
        return errorResponse(c, 'NOT_FOUND', 'errors.members.notFound');
      case 'last_admin':
        return errorResponse(c, 'CONFLICT', 'errors.members.lastAdmin');
    }
  });

  const answerBlock = async (c: Context<AppEnv>, blocked: boolean) => {
    if (!hasIdempotencyKey(c)) {
      return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
    }
    const userId = targetOf(c);
    if (userId === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const actor = c.get('actor');
    const result: BlockResult = await store.setMemberBlocked(actor, userId, blocked);
    switch (result.status) {
      case 'blocked':
      case 'unblocked':
        await store.logSecurityEvent(actor, `member.${result.status}`, { member: userId });
        return successResponse(c, { userId, blocked });
      case 'unchanged':
        return successResponse(c, { userId, blocked });
      case 'forbidden':
        return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
      case 'not_found':
        return errorResponse(c, 'NOT_FOUND', 'errors.members.notFound');
      case 'self':
        return errorResponse(c, 'CONFLICT', 'errors.members.cannotBlockSelf');
    }
  };

  app.post('/members/:userId/block', guards.requireRole(ADMIN_ROLES), (c) => answerBlock(c, true));
  app.post('/members/:userId/unblock', guards.requireRole(ADMIN_ROLES), (c) =>
    answerBlock(c, false),
  );
};
