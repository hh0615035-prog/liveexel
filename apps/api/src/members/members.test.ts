import { MemberList, successEnvelope } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { devUserId } from '../auth/identity.js';
import {
  devLoginRequest,
  devSignIn,
  errorOf,
  jsonMutation,
  sessionFor,
} from '../testing/session-client.js';
import { testApp } from '../testing/test-app.js';

const MembersEnvelope = successEnvelope(MemberList);

/** Alice (admin of her workspace) with Mia (member) and Vic (viewer) in it; Bob has his own. */
const team = async () => {
  const ctx = testApp();
  const alice = await devSignIn(ctx.app, 'alice@example.com', 'Alice');
  const ws = alice.info.workspace.id;
  // Memberships are added to the store directly (invitations are tested on their own).
  ctx.memory.addMember(ws, devUserId('mia@example.com'), 'member');
  ctx.memory.addMember(ws, devUserId('vic@example.com'), 'viewer');
  const mia = await devSignIn(ctx.app, 'mia@example.com', 'Mia');
  const vic = await devSignIn(ctx.app, 'vic@example.com', 'Vic');
  const bob = await devSignIn(ctx.app, 'bob@example.com', 'Bob');
  const miaId = mia.info.user.id;
  return { ...ctx, alice, mia, vic, bob, ws, miaId };
};

const eventsNamed = (ctx: Awaited<ReturnType<typeof team>>, name: string) =>
  ctx.memory.events.filter((e) => e.event === name);

describe('GET /members', () => {
  it('lists the members of the signed-in workspace for every role', async () => {
    const ctx = await team();
    expect(ctx.mia.info.workspace.id).toBe(ctx.ws);
    for (const user of [ctx.alice, ctx.mia, ctx.vic]) {
      const res = await user.request('/members');
      expect(res.status).toBe(200);
      const { members } = MembersEnvelope.parse(await res.json()).data;
      expect(members.map((m) => [m.displayName, m.role, m.blocked])).toEqual([
        ['Alice', 'admin', false],
        ['Mia', 'member', false],
        ['Vic', 'viewer', false],
      ]);
    }
    // IDOR: Bob sees only his own workspace.
    const bobs = MembersEnvelope.parse(await (await ctx.bob.request('/members')).json()).data;
    expect(bobs.members.map((m) => m.displayName)).toEqual(['Bob']);
  });
});

describe('PUT /members/:userId/role', () => {
  it('lets an admin change a role, logs it once, and applies it on the next request', async () => {
    const ctx = await team();
    const change = () =>
      ctx.alice.request(`/members/${ctx.miaId}/role`, jsonMutation('PUT', { role: 'admin' }));
    const res = await change();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { userId: ctx.miaId, role: 'admin' } });
    // Repeating it (same Idempotency-Key) changes nothing and gives the same answer.
    const again = await change();
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ data: { userId: ctx.miaId, role: 'admin' } });
    expect(eventsNamed(ctx, 'member.role_changed')).toEqual([
      {
        event: 'member.role_changed',
        userId: ctx.alice.info.user.id,
        workspaceId: ctx.ws,
        detail: { member: ctx.miaId, from: 'member', to: 'admin' },
      },
    ]);
    // Mia's existing session is an admin session from her next request on.
    const vicId = ctx.vic.info.user.id;
    const promoted = await ctx.mia.request(
      `/members/${vicId}/role`,
      jsonMutation('PUT', { role: 'member' }),
    );
    expect(promoted.status).toBe(200);
  });

  it('takes the admin role away at once', async () => {
    const ctx = await team();
    await ctx.alice.request(`/members/${ctx.miaId}/role`, jsonMutation('PUT', { role: 'admin' }));
    await ctx.alice.request(`/members/${ctx.miaId}/role`, jsonMutation('PUT', { role: 'viewer' }));
    const res = await ctx.mia.request(
      `/members/${ctx.alice.info.user.id}/role`,
      jsonMutation('PUT', { role: 'viewer' }),
    );
    expect(res.status).toBe(403);
    expect((await errorOf(res)).message).toBe('errors.auth.forbidden');
  });

  it.each(['mia', 'vic'] as const)('refuses role changes by a %s (not an admin)', async (who) => {
    const ctx = await team();
    const res = await ctx[who].request(
      `/members/${ctx.alice.info.user.id}/role`,
      jsonMutation('PUT', { role: 'viewer' }),
    );
    expect(res.status).toBe(403);
    expect(eventsNamed(ctx, 'member.role_changed')).toEqual([]);
  });

  it('IDOR: an admin of another workspace cannot reach a member here', async () => {
    const ctx = await team();
    const res = await ctx.bob.request(
      `/members/${ctx.miaId}/role`,
      jsonMutation('PUT', { role: 'viewer' }),
    );
    expect(res.status).toBe(404);
    expect((await errorOf(res)).message).toBe('errors.members.notFound');
    const members = MembersEnvelope.parse(await (await ctx.alice.request('/members')).json()).data;
    expect(members.members.find((m) => m.userId === ctx.miaId)?.role).toBe('member');
  });

  it('never leaves the workspace without an admin', async () => {
    const ctx = await team();
    const res = await ctx.alice.request(
      `/members/${ctx.alice.info.user.id}/role`,
      jsonMutation('PUT', { role: 'member' }),
    );
    expect(res.status).toBe(409);
    expect((await errorOf(res)).message).toBe('errors.members.lastAdmin');
  });

  it.each([
    [
      'no Idempotency-Key',
      { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"role":"viewer"}' },
      'errors.idempotencyKey.required',
    ],
    [
      'a short Idempotency-Key',
      jsonMutation('PUT', { role: 'viewer' }, 'short'),
      'errors.idempotencyKey.required',
    ],
    ['an unknown role', jsonMutation('PUT', { role: 'owner' }), 'errors.validation'],
    [
      'extra fields',
      jsonMutation('PUT', { role: 'viewer', workspaceId: 'x' }),
      'errors.validation',
    ],
    ['no body', jsonMutation('PUT'), 'errors.validation'],
  ])('refuses a request with %s', async (_case, init: RequestInit, message) => {
    const ctx = await team();
    const res = await ctx.alice.request(`/members/${ctx.miaId}/role`, init);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe(message);
    expect(eventsNamed(ctx, 'member.role_changed')).toEqual([]);
  });

  it('refuses an invalid member ID', async () => {
    const ctx = await team();
    const res = await ctx.alice.request(
      '/members/bad%20id!/role',
      jsonMutation('PUT', { role: 'viewer' }),
    );
    expect(res.status).toBe(400);
  });
});

describe('blocking members', () => {
  const block = (ctx: Awaited<ReturnType<typeof team>>, userId: string, action = 'block') =>
    ctx.alice.request(`/members/${userId}/${action}`, jsonMutation('POST'));

  it('ends the member sessions and refuses their next sign-in, until unblocked', async () => {
    const ctx = await team();
    const res = await block(ctx, ctx.miaId);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { userId: ctx.miaId, blocked: true } });
    expect((await block(ctx, ctx.miaId)).status).toBe(200);
    expect(eventsNamed(ctx, 'member.blocked')).toEqual([
      {
        event: 'member.blocked',
        userId: ctx.alice.info.user.id,
        workspaceId: ctx.ws,
        detail: { member: ctx.miaId },
      },
    ]);

    // Her open session is gone at once.
    expect((await ctx.mia.request('/members')).status).toBe(401);
    // Signing in again lands in her own personal workspace, never in Alice's.
    const own = await devSignIn(ctx.app, 'mia@example.com');
    expect(own.info.workspace.id).not.toBe(ctx.ws);
    expect(own.info.role).toBe('admin');
    // Blocked in every workspace: the sign-in is refused and logged.
    ctx.memory.setBlockedKeepingSessions(own.info.workspace.id, ctx.miaId, true);
    const again = await devLoginRequest(ctx.app, { email: 'mia@example.com' });
    expect(again.status).toBe(403);
    expect((await errorOf(again)).message).toBe('errors.auth.blocked');
    expect(again.headers.getSetCookie()).toEqual([]);
    expect(eventsNamed(ctx, 'auth.login_refused')).toHaveLength(1);
    ctx.memory.setBlockedKeepingSessions(own.info.workspace.id, ctx.miaId, false);
    const members = MembersEnvelope.parse(await (await ctx.alice.request('/members')).json()).data;
    expect(members.members.find((m) => m.userId === ctx.miaId)?.blocked).toBe(true);

    const unblocked = await block(ctx, ctx.miaId, 'unblock');
    expect(unblocked.status).toBe(200);
    expect(eventsNamed(ctx, 'member.unblocked')).toHaveLength(1);
    const back = await devSignIn(ctx.app, 'mia@example.com');
    expect(back.info.workspace.id).toBe(ctx.ws);
  });

  it('checks the block on every request, even for a session that is still open', async () => {
    const ctx = await team();
    ctx.memory.setBlockedKeepingSessions(ctx.ws, ctx.miaId, true);
    for (const [path, init] of [
      ['/members', {}],
      ['/auth/session', {}],
      ['/auth/logout', { method: 'POST' }],
    ] as const) {
      const res = await ctx.mia.request(path, init);
      expect(res.status).toBe(403);
      expect((await errorOf(res)).message).toBe('errors.auth.blocked');
    }
    ctx.memory.setBlockedKeepingSessions(ctx.ws, ctx.miaId, false);
    expect((await ctx.mia.request('/members')).status).toBe(200);
  });

  it('refuses blocking oneself, blocks by non-admins, and members of other workspaces', async () => {
    const ctx = await team();
    const self = await block(ctx, ctx.alice.info.user.id);
    expect(self.status).toBe(409);
    expect((await errorOf(self)).message).toBe('errors.members.cannotBlockSelf');
    const byMember = await ctx.mia.request(
      `/members/${ctx.vic.info.user.id}/block`,
      jsonMutation('POST'),
    );
    expect(byMember.status).toBe(403);
    const byViewer = await ctx.vic.request(`/members/${ctx.miaId}/block`, jsonMutation('POST'));
    expect(byViewer.status).toBe(403);
    const otherWorkspace = await ctx.bob.request(
      `/members/${ctx.miaId}/block`,
      jsonMutation('POST'),
    );
    expect(otherWorkspace.status).toBe(404);
    const bobBlocksAlice = await ctx.bob.request(
      `/members/${ctx.alice.info.user.id}/block`,
      jsonMutation('POST'),
    );
    expect(bobBlocksAlice.status).toBe(404);
    expect(eventsNamed(ctx, 'member.blocked')).toEqual([]);
    expect((await ctx.mia.request('/members')).status).toBe(200);
  });

  it('needs an Idempotency-Key and the CSRF token', async () => {
    const ctx = await team();
    const noKey = await ctx.alice.request(`/members/${ctx.miaId}/block`, { method: 'POST' });
    expect(noKey.status).toBe(400);
    const noCsrf = await sessionFor(ctx.app, ctx.alice.token)(
      `/members/${ctx.miaId}/block`,
      jsonMutation('POST'),
    );
    expect(noCsrf.status).toBe(403);
    expect(eventsNamed(ctx, 'member.blocked')).toEqual([]);
  });
});
