import {
  AcceptInvitationRequest,
  CreateInvitationRequest,
  InvitationId,
  newId,
  type IdGenerator,
  type InvitationList,
  type InvitationSummary,
  type RevokedInvitation,
} from '@livetables/contracts';
import { ADMIN_ROLES, ANY_ROLE, type InvitationInfo } from '@livetables/server-core';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../app-env.js';
import { sha256Hex, type AuthKeys } from '../auth/crypto.js';
import type { Guards } from '../auth/guards.js';
import { sessionInfoFor, startSession } from '../auth/sessions.js';
import type { AuthStore } from '../auth/store.js';
import { hasIdempotencyKey, readJsonBody } from '../request-body.js';
import { errorResponse, successResponse } from '../respond.js';
import {
  failure,
  parseJsonBody,
  runIdempotent,
  success,
  type IdempotencyStore,
} from '../workbooks/idempotent.js';

export interface InvitationRouteDeps {
  readonly store: AuthStore;
  readonly keys: AuthKeys;
  readonly guards: Guards;
  /** Idempotency-Keys of POST /invitations (the workbook store keeps them). */
  readonly idempotency: IdempotencyStore;
  /** IDs of new invitations. */
  readonly generateId: IdGenerator;
}

/** What a response may carry: never the token or its hash. */
export const invitationSummaryOf = (info: InvitationInfo): InvitationSummary => ({
  id: info.id,
  email: info.email,
  role: info.role,
  status: info.status,
  emailStatus: info.emailStatus,
  createdAt: info.createdAt.toISOString(),
  expiresAt: info.expiresAt.toISOString(),
});

/**
 * Invitations to the signed-in workspace (P39):
 * - GET /invitations: open invitations, newest first (admins only: addresses are personal data).
 * - POST /invitations: invites an email address with a role (admins only); the worker emails the
 *   link. A retry with the same Idempotency-Key gets the stored answer.
 * - POST /invitations/:id/revoke: the link stops working (admins only).
 * - POST /invitations/accept: the invited person, signed in with the invited address, sends the
 *   token from the link; they become a member and their session moves to that workspace (a new
 *   session cookie; the answer is its SessionInfo).
 * Mutations need an Idempotency-Key. Creating, revoking, accepting and refused accepts are
 * written to security_log (never the address or the token).
 */
export const registerInvitationRoutes = (app: Hono<AppEnv>, deps: InvitationRouteDeps) => {
  const { store, guards, keys } = deps;

  /** The `:id` path parameter, when it is a valid ID. */
  const invitationIdOf = (c: Context<AppEnv>): InvitationId | null => {
    const parsed = InvitationId.safeParse(c.req.param('id'));
    return parsed.success ? parsed.data : null;
  };

  app.get('/invitations', guards.requireRole(ADMIN_ROLES), async (c) => {
    const invitations = await store.listInvitations(c.get('actor'));
    const list: InvitationList = { invitations: invitations.map(invitationSummaryOf) };
    return successResponse(c, list);
  });

  app.post('/invitations', guards.requireRole(ADMIN_ROLES), (c) =>
    runIdempotent(c, deps.idempotency, async (raw) => {
      const body = parseJsonBody(c, raw, CreateInvitationRequest);
      if (body === null) return failure(c, 'VALIDATION', 'errors.invitations.invalid');
      const actor = c.get('actor');
      const result = await store.createInvitation(actor, {
        id: newId(InvitationId, deps.generateId),
        email: body.email,
        role: body.role,
        locale: body.locale,
      });
      switch (result.status) {
        case 'created':
          await store.logSecurityEvent(actor, 'invitation.created', {
            invitation: result.invitation.id,
            role: result.invitation.role,
          });
          return success(c, invitationSummaryOf(result.invitation));
        case 'forbidden':
          return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
        case 'already_member':
          return failure(c, 'CONFLICT', 'errors.invitations.alreadyMember');
        case 'already_invited':
          return failure(c, 'CONFLICT', 'errors.invitations.alreadyInvited');
        case 'daily_cap':
          return failure(c, 'RATE_LIMITED', 'errors.invitations.dailyCap');
      }
    }),
  );

  app.post('/invitations/accept', guards.requireRole(ANY_ROLE), async (c) => {
    if (!hasIdempotencyKey(c)) {
      return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
    }
    const body = await readJsonBody(c, AcceptInvitationRequest);
    if (body === null) return errorResponse(c, 'VALIDATION', 'errors.invitations.invalidLink');
    const actor = c.get('actor');
    const result = await store.acceptInvitation(actor, sha256Hex(body.token));
    if (result.status !== 'accepted') {
      await store.logSecurityEvent(actor, 'invitation.accept_refused', { reason: result.status });
    }
    switch (result.status) {
      case 'accepted': {
        const token = await startSession(c, store, keys, result.actor);
        if (token === null) return errorResponse(c, 'FORBIDDEN', 'errors.invitations.blocked');
        await store.logSecurityEvent(result.actor, 'invitation.accepted', {
          invitation: result.invitationId,
          role: result.actor.role,
          again: result.again,
        });
        const info = await sessionInfoFor(store, keys, result.actor, token);
        if (info === null) return errorResponse(c, 'UNAUTHENTICATED', 'errors.auth.required');
        return successResponse(c, info);
      }
      case 'not_found':
        return errorResponse(c, 'NOT_FOUND', 'errors.invitations.invalidLink');
      case 'expired':
        return errorResponse(c, 'NOT_FOUND', 'errors.invitations.expired');
      case 'wrong_account':
        return errorResponse(c, 'FORBIDDEN', 'errors.invitations.wrongAccount');
      case 'blocked':
        return errorResponse(c, 'FORBIDDEN', 'errors.invitations.blocked');
    }
  });

  app.post('/invitations/:id/revoke', guards.requireRole(ADMIN_ROLES), async (c) => {
    if (!hasIdempotencyKey(c)) {
      return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
    }
    const id = invitationIdOf(c);
    if (id === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const actor = c.get('actor');
    const result = await store.revokeInvitation(actor, id);
    const revoked: RevokedInvitation = { id, revoked: true };
    switch (result.status) {
      case 'revoked':
        await store.logSecurityEvent(actor, 'invitation.revoked', { invitation: id });
        return successResponse(c, revoked);
      case 'unchanged':
        return successResponse(c, revoked);
      case 'forbidden':
        return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
      case 'not_found':
        return errorResponse(c, 'NOT_FOUND', 'errors.invitations.notFound');
      case 'accepted':
        return errorResponse(c, 'CONFLICT', 'errors.invitations.alreadyAccepted');
    }
  });
};
