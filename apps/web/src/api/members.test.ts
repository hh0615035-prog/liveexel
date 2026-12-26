import {
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  InvitationId,
  UserId,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { createApiClient, type FetchFunction } from './client.js';
import { membersApi } from './members.js';

const BASE = 'http://localhost:8787';
const KEY = IdempotencyKey.parse('idempotency-key-0001');
const MIA = UserId.parse('u_mia');
const INVITATION = {
  id: 'inv_1',
  email: 'ivy@example.com',
  role: 'viewer',
  status: 'pending',
  emailStatus: 'sent',
  createdAt: '2026-12-23T10:00:00Z',
  expiresAt: '2026-12-26T10:00:00Z',
};
const TOKEN = 'a'.repeat(43);

const answering = (data: unknown) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchFunction = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify({ data, requestId: 'req_1' }), { status: 200 }),
    );
  };
  const client = createApiClient({ baseUrl: BASE, fetch });
  client.setCsrfToken('csrf-1');
  return { api: membersApi(client), calls };
};

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
const headersOf = (init: RequestInit | undefined) => init?.headers as Record<string, string>;
const callsOf = (calls: { url: string; init: RequestInit }[]) =>
  calls.map(({ url, init }) => [init.method, url, bodyOf(init)]);

describe('members API', () => {
  it('lists members and changes a role', async () => {
    const list = answering({
      members: [{ userId: 'u_mia', displayName: 'Mia', role: 'member', blocked: false }],
    });
    expect((await list.api.list()).ok).toBe(true);
    const role = answering({ userId: 'u_mia', role: 'viewer' });
    expect(await role.api.changeRole(MIA, 'viewer')).toMatchObject({
      ok: true,
      data: { role: 'viewer' },
    });
    expect([...callsOf(list.calls), ...callsOf(role.calls)]).toEqual([
      ['GET', `${BASE}/members`, undefined],
      ['PUT', `${BASE}/members/u_mia/role`, { role: 'viewer' }],
    ]);
  });

  it('blocks and unblocks a member', async () => {
    const block = answering({ userId: 'u_mia', blocked: true });
    expect((await block.api.setBlocked(MIA, true)).ok).toBe(true);
    const unblock = answering({ userId: 'u_mia', blocked: false });
    expect((await unblock.api.setBlocked(MIA, false)).ok).toBe(true);
    expect([...callsOf(block.calls), ...callsOf(unblock.calls)]).toEqual([
      ['POST', `${BASE}/members/u_mia/block`, undefined],
      ['POST', `${BASE}/members/u_mia/unblock`, undefined],
    ]);
  });

  it('invites with the given Idempotency-Key, lists and revokes invitations', async () => {
    const invite = answering(INVITATION);
    const request = { email: 'ivy@example.com', role: 'viewer', locale: 'es' } as const;
    expect(await invite.api.invite(request, KEY)).toMatchObject({ ok: true, data: INVITATION });
    expect(headersOf(invite.calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBe(KEY);
    const list = answering({ invitations: [INVITATION] });
    expect((await list.api.invitations()).ok).toBe(true);
    const revoke = answering({ id: 'inv_1', revoked: true });
    expect((await revoke.api.revoke(InvitationId.parse('inv_1'))).ok).toBe(true);
    expect([...callsOf(invite.calls), ...callsOf(list.calls), ...callsOf(revoke.calls)]).toEqual([
      ['POST', `${BASE}/invitations`, request],
      ['GET', `${BASE}/invitations`, undefined],
      ['POST', `${BASE}/invitations/inv_1/revoke`, undefined],
    ]);
  });

  it('accepts an invitation with the token in the body, expecting the new session', async () => {
    const session = {
      user: { id: 'u_ivy', email: 'ivy@example.com', displayName: 'Ivy' },
      workspace: { id: 'w_ada', name: 'Engines' },
      role: 'viewer',
      csrfToken: 'csrf-2',
    };
    const accept = answering(session);
    expect(await accept.api.accept(TOKEN)).toMatchObject({ ok: true, data: session });
    expect(callsOf(accept.calls)).toEqual([
      ['POST', `${BASE}/invitations/accept`, { token: TOKEN }],
    ]);
    // The token never goes into the URL.
    expect(accept.calls[0]?.url).not.toContain(TOKEN);
  });

  it('refuses an invitation answer that carries a token', async () => {
    const { api } = answering({ invitations: [{ ...INVITATION, token: TOKEN }] });
    expect((await api.invitations()).ok).toBe(false);
  });
});
