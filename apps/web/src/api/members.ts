// The API's member and invitation routes (apps/api/src/members/routes.ts and
// apps/api/src/invitations/routes.ts, P39), typed by the contracts schemas.
import {
  InvitationList,
  InvitationSummary,
  MemberBlockResult,
  MemberList,
  MemberRoleResult,
  RevokedInvitation,
  SessionInfo,
  type CreateInvitationRequest,
  type IdempotencyKey,
  type InvitationId,
  type InvitationToken,
  type Role,
  type UserId,
} from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

export interface MembersApi {
  /** The members of the signed-in workspace (any role). */
  readonly list: () => Promise<ApiResult<MemberList>>;
  /** Gives a member another role (admins only). */
  readonly changeRole: (userId: UserId, role: Role) => Promise<ApiResult<MemberRoleResult>>;
  /** Blocks or unblocks a member (admins only, never themselves). */
  readonly setBlocked: (userId: UserId, blocked: boolean) => Promise<ApiResult<MemberBlockResult>>;
  /** Open invitations (admins only). */
  readonly invitations: () => Promise<ApiResult<InvitationList>>;
  /**
   * Invites an address. A retry of the same invitation sends the same `key`: the server then
   * answers with the invitation the first attempt made.
   */
  readonly invite: (
    request: CreateInvitationRequest,
    key: IdempotencyKey,
  ) => Promise<ApiResult<InvitationSummary>>;
  /** Revokes an open invitation (admins only). */
  readonly revoke: (id: InvitationId) => Promise<ApiResult<RevokedInvitation>>;
  /**
   * Accepts the invitation of a link's token: the session then works in its workspace (the API
   * sets a new session cookie and answers with its SessionInfo).
   */
  readonly accept: (token: InvitationToken) => Promise<ApiResult<SessionInfo>>;
}

const memberPath = (userId: UserId, action: string) =>
  `/members/${encodeURIComponent(userId)}/${action}`;

export const membersApi = (client: ApiClient): MembersApi => ({
  list: () => client.get('/members', MemberList),
  changeRole: (userId, role) =>
    client.mutate('PUT', memberPath(userId, 'role'), MemberRoleResult, { body: { role } }),
  setBlocked: (userId, blocked) =>
    client.mutate('POST', memberPath(userId, blocked ? 'block' : 'unblock'), MemberBlockResult),
  invitations: () => client.get('/invitations', InvitationList),
  invite: (request, key) =>
    client.mutate('POST', '/invitations', InvitationSummary, {
      body: request,
      idempotencyKey: key,
    }),
  revoke: (id) =>
    client.mutate('POST', `/invitations/${encodeURIComponent(id)}/revoke`, RevokedInvitation),
  accept: (token) => client.mutate('POST', '/invitations/accept', SessionInfo, { body: { token } }),
});
