import { randomBytes } from 'node:crypto';
import {
  InvitationList,
  InvitationSummary,
  MemberList,
  SessionInfo,
  invitationExpiryHours,
  invitationsPerWorkspacePerDay,
  successEnvelope,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../auth/crypto.js';
import { devUserId } from '../auth/identity.js';
import { devSignIn, errorOf, jsonMutation, sessionFor } from '../testing/session-client.js';
import { setCookieValue, testApp } from '../testing/test-app.js';

const SummaryEnvelope = successEnvelope(InvitationSummary);
const ListEnvelope = successEnvelope(InvitationList);
const SessionEnvelope = successEnvelope(SessionInfo);
const MembersEnvelope = successEnvelope(MemberList);

/** Alice (admin) with Mia (member) and Vic (viewer); Bob, Ivy and Eve have workspaces of their own. */
const team = async () => {
  const ctx = testApp();
  const alice = await devSignIn(ctx.app, 'alice@example.com', 'Alice');
  const ws = alice.info.workspace.id;
  ctx.memory.addMember(ws, devUserId('mia@example.com'), 'member');
  ctx.memory.addMember(ws, devUserId('vic@example.com'), 'viewer');
  const mia = await devSignIn(ctx.app, 'mia@example.com', 'Mia');
  const vic = await devSignIn(ctx.app, 'vic@example.com', 'Vic');
  const bob = await devSignIn(ctx.app, 'bob@example.com', 'Bob');
  const ivy = await devSignIn(ctx.app, 'ivy@example.com', 'Ivy');
  const eve = await devSignIn(ctx.app, 'eve@example.com', 'Eve');
  let keys = 0;
  /** A new Idempotency-Key of at least 16 characters. */
  const key = () => `test-invite-key-${String((keys += 1)).padStart(4, '0')}`;
  const invite = (body: unknown, who = alice, idempotencyKey = key()) =>
    who.request('/invitations', jsonMutation('POST', body, idempotencyKey));
  /** Invites `email` and returns the invitation. */
  const invited = async (email: string, role = 'member') => {
    const res = await invite({ email, role, locale: 'en' });
    expect(res.status).toBe(200);
    return SummaryEnvelope.parse(await res.json()).data;
  };
  /** As the worker does: emails the link, so its token works. */
  const sent = (id: string) => {
    const token = randomBytes(32).toString('base64url');
    ctx.memory.setInvitationSent(id, sha256Hex(token));
    return token;
  };
  const accept = (who: typeof ivy, token: unknown) =>
    who.request('/invitations/accept', jsonMutation('POST', { token }, key()));
  const eventsNamed = (name: string) => ctx.memory.events.filter((e) => e.event === name);
  return {
    ...ctx,
    alice,
    mia,
    vic,
    bob,
    ivy,
    eve,
    ws,
    key,
    invite,
    invited,
    sent,
    accept,
    eventsNamed,
  };
};

describe('POST /invitations', () => {
  it('lets an admin invite an address with a role, logged without the address', async () => {
    const ctx = await team();
    const idempotencyKey = ctx.key();
    const body = { email: 'Ola@Example.com', role: 'viewer', locale: 'ru' };
    const res = await ctx.invite(body, ctx.alice, idempotencyKey);
    expect(res.status).toBe(200);
    const invitation = SummaryEnvelope.parse(await res.json()).data;
    expect(invitation).toMatchObject({
      email: 'ola@example.com',
      role: 'viewer',
      status: 'pending',
      emailStatus: 'pending',
    });
    expect(Date.parse(invitation.expiresAt) - Date.parse(invitation.createdAt)).toBe(
      invitationExpiryHours * 3_600_000,
    );
    // A retry gets the stored answer and makes no second invitation.
    const again = await ctx.invite(body, ctx.alice, idempotencyKey);
    expect(SummaryEnvelope.parse(await again.json()).data.id).toBe(invitation.id);
    expect(ctx.memory.invitations).toHaveLength(1);
    expect(ctx.eventsNamed('invitation.created')).toEqual([
      {
        event: 'invitation.created',
        userId: ctx.alice.info.user.id,
        workspaceId: ctx.ws,
        detail: { invitation: invitation.id, role: 'viewer' },
      },
    ]);
    expect(JSON.stringify(ctx.memory.events)).not.toContain('ola@example.com');
  });

  it('refuses members, viewers, bad bodies, members’ and invited addresses', async () => {
    const ctx = await team();
    await ctx.invited('ola@example.com');
    const body = { email: 'new@example.com', role: 'member', locale: 'en' };
    for (const who of [ctx.mia, ctx.vic]) {
      const res = await ctx.invite(body, who);
      expect(res.status).toBe(403);
    }
    const cases: [unknown, number, string][] = [
      [
        { email: 'not-an-address', role: 'member', locale: 'en' },
        400,
        'errors.invitations.invalid',
      ],
      [
        { email: 'new@example.com', role: 'owner', locale: 'en' },
        400,
        'errors.invitations.invalid',
      ],
      [
        { email: 'OLA@example.com', role: 'member', locale: 'en' },
        409,
        'errors.invitations.alreadyInvited',
      ],
      [
        { email: 'mia@example.com', role: 'admin', locale: 'en' },
        409,
        'errors.invitations.alreadyMember',
      ],
    ];
    for (const [request, status, message] of cases) {
      const res = await ctx.invite(request);
      expect(res.status).toBe(status);
      expect((await errorOf(res)).message).toBe(message);
    }
    const noKey = await ctx.alice.request('/invitations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(noKey.status).toBe(400);
    expect(ctx.memory.invitations).toHaveLength(1);
  });

  it('stops at the daily cap', async () => {
    const ctx = await team();
    for (let i = 0; i < invitationsPerWorkspacePerDay; i += 1) {
      await ctx.invited(`cap-${String(i)}@example.com`);
    }
    const res = await ctx.invite({ email: 'more@example.com', role: 'member', locale: 'en' });
    expect(res.status).toBe(429);
    expect((await errorOf(res)).message).toBe('errors.invitations.dailyCap');
    // A day later the workspace may invite again.
    ctx.clock.ms += 24 * 3_600_000 + 1;
    expect(
      (await ctx.invite({ email: 'more@example.com', role: 'member', locale: 'en' })).status,
    ).toBe(200);
  });
});

describe('GET /invitations', () => {
  it('lists open invitations to admins of the workspace only', async () => {
    const ctx = await team();
    const first = await ctx.invited('one@example.com');
    ctx.clock.ms += 1000;
    const second = await ctx.invited('two@example.com', 'admin');
    const res = await ctx.alice.request('/invitations');
    expect(res.status).toBe(200);
    const { invitations } = ListEnvelope.parse(await res.json()).data;
    expect(invitations.map((i) => [i.id, i.email, i.role])).toEqual([
      [second.id, 'two@example.com', 'admin'],
      [first.id, 'one@example.com', 'member'],
    ]);
    for (const who of [ctx.mia, ctx.vic]) {
      expect((await who.request('/invitations')).status).toBe(403);
    }
    // IDOR: Bob sees only his own workspace's invitations.
    const bobs = ListEnvelope.parse(await (await ctx.bob.request('/invitations')).json()).data;
    expect(bobs.invitations).toEqual([]);
    // An expired link stays listed (to revoke it), marked expired.
    ctx.clock.ms += invitationExpiryHours * 3_600_000;
    const later = ListEnvelope.parse(await (await ctx.alice.request('/invitations')).json()).data;
    expect(later.invitations.map((i) => i.status)).toEqual(['expired', 'expired']);
  });
});

describe('POST /invitations/:id/revoke', () => {
  it('lets an admin of the workspace revoke, logged once', async () => {
    const ctx = await team();
    const invitation = await ctx.invited('ola@example.com');
    const path = `/invitations/${invitation.id}/revoke`;
    expect((await ctx.vic.request(path, jsonMutation('POST', undefined, ctx.key()))).status).toBe(
      403,
    );
    expect((await ctx.mia.request(path, jsonMutation('POST', undefined, ctx.key()))).status).toBe(
      403,
    );
    // IDOR: another workspace's admin cannot find it.
    const bobs = await ctx.bob.request(path, jsonMutation('POST', undefined, ctx.key()));
    expect(bobs.status).toBe(404);
    expect((await errorOf(bobs)).message).toBe('errors.invitations.notFound');
    for (let i = 0; i < 2; i += 1) {
      const res = await ctx.alice.request(path, jsonMutation('POST', undefined, ctx.key()));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ data: { id: invitation.id, revoked: true } });
    }
    expect(ctx.eventsNamed('invitation.revoked')).toEqual([
      {
        event: 'invitation.revoked',
        userId: ctx.alice.info.user.id,
        workspaceId: ctx.ws,
        detail: { invitation: invitation.id },
      },
    ]);
    const list = ListEnvelope.parse(await (await ctx.alice.request('/invitations')).json()).data;
    expect(list.invitations).toEqual([]);
    expect(
      (
        await ctx.alice.request(
          '/invitations/bad%20id/revoke',
          jsonMutation('POST', undefined, ctx.key()),
        )
      ).status,
    ).toBe(400);
    expect((await ctx.alice.request(path, { method: 'POST' })).status).toBe(400);
  });

  it('cannot revoke an accepted invitation', async () => {
    const ctx = await team();
    const invitation = await ctx.invited('ivy@example.com');
    expect((await ctx.accept(ctx.ivy, ctx.sent(invitation.id))).status).toBe(200);
    const res = await ctx.alice.request(
      `/invitations/${invitation.id}/revoke`,
      jsonMutation('POST', undefined, ctx.key()),
    );
    expect(res.status).toBe(409);
    expect((await errorOf(res)).message).toBe('errors.invitations.alreadyAccepted');
  });
});

describe('POST /invitations/accept', () => {
  it('makes the invited account a member and moves its session to the workspace', async () => {
    const ctx = await team();
    const invitation = await ctx.invited('ivy@example.com', 'viewer');
    const token = ctx.sent(invitation.id);
    const res = await ctx.accept(ctx.ivy, token);
    expect(res.status).toBe(200);
    const info = SessionEnvelope.parse(await res.json()).data;
    expect(info).toMatchObject({
      user: { id: ctx.ivy.info.user.id, email: 'ivy@example.com' },
      workspace: { id: ctx.ws },
      role: 'viewer',
    });
    // A new session: the old cookie no longer works, the new one works in Alice's workspace.
    const cookie = setCookieValue(res, 'lt_session');
    expect(cookie).toBeDefined();
    expect(cookie).not.toBe(ctx.ivy.token);
    expect((await ctx.ivy.request('/auth/session')).status).toBe(401);
    const ivy = sessionFor(ctx.app, cookie ?? '', info.csrfToken);
    const members = MembersEnvelope.parse(await (await ivy('/members')).json()).data.members;
    expect(members.map((m) => [m.displayName, m.role])).toContainEqual(['Ivy', 'viewer']);
    expect(ctx.eventsNamed('invitation.accepted')).toEqual([
      {
        event: 'invitation.accepted',
        userId: ctx.ivy.info.user.id,
        workspaceId: ctx.ws,
        detail: { invitation: invitation.id, role: 'viewer', again: false },
      },
    ]);
    // Viewers stay read-only.
    expect((await ivy('/invitations')).status).toBe(403);
    // Accepting again (a lost answer) gives the same workspace.
    const again = await ivy('/invitations/accept', jsonMutation('POST', { token }, ctx.key()));
    expect(again.status).toBe(200);
    expect(SessionEnvelope.parse(await again.json()).data.workspace.id).toBe(ctx.ws);
  });

  it.each([
    ['a token nobody was sent', 'unknown', 404, 'errors.invitations.invalidLink'],
    ['a malformed token', 'malformed', 400, 'errors.invitations.invalidLink'],
    ['another account', 'eve', 403, 'errors.invitations.wrongAccount'],
    ['an expired link', 'expired', 404, 'errors.invitations.expired'],
    ['a revoked invitation', 'revoked', 404, 'errors.invitations.invalidLink'],
  ])('refuses %s and logs it', async (_case, kind, status, message) => {
    const ctx = await team();
    const invitation = await ctx.invited('ivy@example.com');
    let token: unknown = ctx.sent(invitation.id);
    let who = ctx.ivy;
    if (kind === 'unknown') token = randomBytes(32).toString('base64url');
    if (kind === 'malformed') token = 'short';
    if (kind === 'eve') who = ctx.eve;
    if (kind === 'expired') ctx.clock.ms += invitationExpiryHours * 3_600_000;
    if (kind === 'revoked') {
      await ctx.alice.request(
        `/invitations/${invitation.id}/revoke`,
        jsonMutation('POST', undefined, ctx.key()),
      );
    }
    const res = await ctx.accept(who, token);
    expect(res.status).toBe(status);
    expect((await errorOf(res)).message).toBe(message);
    // The session stays where it was.
    expect(setCookieValue(res, 'lt_session')).toBeUndefined();
    const session = SessionEnvelope.parse(await (await who.request('/auth/session')).json()).data;
    expect(session.workspace.id).not.toBe(ctx.ws);
    if (status !== 400) expect(ctx.eventsNamed('invitation.accept_refused')).toHaveLength(1);
    expect(ctx.memory.events.some((e) => e.event === 'invitation.accepted')).toBe(false);
  });

  it('refuses a member blocked in that workspace', async () => {
    const ctx = await team();
    const invitation = await ctx.invited('ivy@example.com');
    const token = ctx.sent(invitation.id);
    ctx.memory.addMember(ctx.ws, ctx.ivy.info.user.id, 'member');
    ctx.memory.setBlockedKeepingSessions(ctx.ws, ctx.ivy.info.user.id, true);
    const res = await ctx.accept(ctx.ivy, token);
    expect(res.status).toBe(403);
    expect((await errorOf(res)).message).toBe('errors.invitations.blocked');
  });

  it('needs a session and an Idempotency-Key', async () => {
    const ctx = await team();
    const invitation = await ctx.invited('ivy@example.com');
    const token = ctx.sent(invitation.id);
    const noKey = await ctx.ivy.request('/invitations/accept', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(noKey.status).toBe(400);
    const anonymous = await ctx.app.request('/invitations/accept', {
      ...jsonMutation('POST', { token }, ctx.key()),
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': 'anonymous',
        'Idempotency-Key': ctx.key(),
      },
    });
    expect(anonymous.status).toBe(401);
    // A forged request without the session's CSRF token is refused.
    const forged = await ctx.ivy.request('/invitations/accept', {
      ...jsonMutation('POST', { token }, ctx.key()),
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': 'wrong',
        'Idempotency-Key': ctx.key(),
      },
    });
    expect(forged.status).toBe(403);
    expect(ctx.memory.invitations[0]?.acceptedBy).toBeNull();
  });
});
