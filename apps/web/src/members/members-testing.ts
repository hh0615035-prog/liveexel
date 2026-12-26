// Test helpers for the members screen (P39): member and invitation fixtures and a fake MembersApi
// whose answers the test scripts. It records every call.
import {
  InvitationSummary,
  MemberInfo,
  type CreateInvitationRequest,
  type IdempotencyKey,
} from '@livetables/contracts';
import type { MembersApi } from '../api/members.js';
import { never } from '../workbook/server-testing.js';

export const ADA: MemberInfo = MemberInfo.parse({
  userId: 'u_ada',
  displayName: 'Ada Lovelace',
  role: 'admin',
  blocked: false,
});

export const MIA: MemberInfo = MemberInfo.parse({
  userId: 'u_mia',
  displayName: 'Mia',
  role: 'member',
  blocked: false,
});

/** A blocked viewer whose name looks like markup (shown as text). */
export const VIC: MemberInfo = MemberInfo.parse({
  userId: 'u_vic',
  displayName: '<b>Vic</b>',
  role: 'viewer',
  blocked: true,
});

export const IVY_INVITATION: InvitationSummary = InvitationSummary.parse({
  id: 'inv_ivy',
  email: 'ivy@example.com',
  role: 'viewer',
  status: 'pending',
  emailStatus: 'sent',
  createdAt: '2026-12-23T10:00:00Z',
  expiresAt: '2026-12-26T10:00:00Z',
});

export const OLD_INVITATION: InvitationSummary = InvitationSummary.parse({
  id: 'inv_old',
  email: 'old@example.com',
  role: 'member',
  status: 'expired',
  emailStatus: 'failed',
  createdAt: '2026-12-01T10:00:00Z',
  expiresAt: '2026-12-04T10:00:00Z',
});

export type MembersCall =
  | { readonly method: 'list' | 'invitations' }
  | { readonly method: 'changeRole'; readonly userId: string; readonly role: string }
  | { readonly method: 'setBlocked'; readonly userId: string; readonly blocked: boolean }
  | {
      readonly method: 'invite';
      readonly request: CreateInvitationRequest;
      readonly key: IdempotencyKey;
    }
  | { readonly method: 'revoke'; readonly id: string }
  | { readonly method: 'accept'; readonly token: string };

type Handlers = { -readonly [K in keyof MembersApi]?: MembersApi[K] };

/** A fake MembersApi: every call is recorded, then answered by `handlers` (or never). */
export const fakeMembersApi = (handlers: Handlers = {}) => {
  const calls: MembersCall[] = [];
  const api: MembersApi = {
    list: () => {
      calls.push({ method: 'list' });
      return handlers.list?.() ?? never();
    },
    changeRole: (userId, role) => {
      calls.push({ method: 'changeRole', userId, role });
      return handlers.changeRole?.(userId, role) ?? never();
    },
    setBlocked: (userId, blocked) => {
      calls.push({ method: 'setBlocked', userId, blocked });
      return handlers.setBlocked?.(userId, blocked) ?? never();
    },
    invitations: () => {
      calls.push({ method: 'invitations' });
      return handlers.invitations?.() ?? never();
    },
    invite: (request, key) => {
      calls.push({ method: 'invite', request, key });
      return handlers.invite?.(request, key) ?? never();
    },
    revoke: (id) => {
      calls.push({ method: 'revoke', id });
      return handlers.revoke?.(id) ?? never();
    },
    accept: (token) => {
      calls.push({ method: 'accept', token });
      return handlers.accept?.(token) ?? never();
    },
  };
  return { api, calls };
};
