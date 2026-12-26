import {
  CellId,
  EmailUnsubscribed,
  NotificationEmailSettings,
  NotificationList,
  ReadAllNotifications,
  ReadNotification,
  WorkbookId,
  emailUnsubscribePath,
  successEnvelope,
} from '@livetables/contracts';
import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isCsrfExempt } from '../auth/guards.js';
import { devUserId } from '../auth/identity.js';
import { ANONYMOUS_CSRF, devSignIn, errorOf, jsonMutation } from '../testing/session-client.js';
import { testApp } from '../testing/test-app.js';

const List = successEnvelope(NotificationList);
const Read = successEnvelope(ReadNotification);
const ReadAll = successEnvelope(ReadAllNotifications);
const Settings = successEnvelope(NotificationEmailSettings);
const Unsubscribed = successEnvelope(EmailUnsubscribed);

const wb = WorkbookId.parse('wb-1');
const cell = CellId.parse('cell-1');

/** Alice (admin) with Vic (viewer) in her workspace; Bob has his own. */
const team = async () => {
  const ctx = testApp();
  const alice = await devSignIn(ctx.app, 'alice@example.com', 'Alice');
  const ws = alice.info.workspace.id;
  ctx.memory.addMember(ws, devUserId('vic@example.com'), 'viewer');
  const vic = await devSignIn(ctx.app, 'vic@example.com', 'Vic');
  const bob = await devSignIn(ctx.app, 'bob@example.com', 'Bob');
  const of = (who: typeof alice) => ({ workspaceId: ws, userId: who.info.user.id });
  return { ...ctx, alice, vic, bob, ws, of };
};

const read = (key: string) => jsonMutation('POST', undefined, key);

describe('notifications', () => {
  it('lists the member’s own notifications, newest first, with the unread count', async () => {
    const ctx = await team();
    ctx.notifications.add(ctx.of(ctx.vic), wb, cell, 'First');
    ctx.notifications.add(ctx.of(ctx.vic), wb, cell, 'Second');
    ctx.notifications.add(ctx.of(ctx.alice), wb, cell, 'For Alice');
    const res = await ctx.vic.request('/notifications');
    expect(res.status).toBe(200);
    const data = List.parse(await res.json()).data;
    expect(data.unread).toBe(2);
    expect(data.notifications.map((n) => n.message)).toEqual(['Second', 'First']);
    expect(data.notifications[0]).toMatchObject({
      workbookId: 'wb-1',
      cellId: 'cell-1',
      email: false,
      readAt: null,
    });
    expect(List.parse(await (await ctx.bob.request('/notifications')).json()).data).toEqual({
      notifications: [],
      unread: 0,
    });
  });

  it('marks one or all read; nobody else can mark them (IDOR)', async () => {
    const ctx = await team();
    const one = ctx.notifications.add(ctx.of(ctx.vic), wb, cell, 'One');
    ctx.notifications.add(ctx.of(ctx.vic), wb, cell, 'Two');
    for (const who of [ctx.alice, ctx.bob]) {
      const res = await who.request(`/notifications/${one.id}/read`, read('read-key-0000000001'));
      expect(res.status).toBe(404);
      expect((await errorOf(res)).message).toBe('errors.notification.notFound');
    }
    const res = await ctx.vic.request(`/notifications/${one.id}/read`, read('read-key-0000000002'));
    expect(res.status).toBe(200);
    expect(Read.parse(await res.json()).data).toEqual({ id: one.id, read: true });
    // Reading it again is no error.
    const again = await ctx.vic.request(
      `/notifications/${one.id}/read`,
      read('read-key-0000000003'),
    );
    expect(again.status).toBe(200);

    const all = await ctx.vic.request('/notifications/read-all', read('read-key-0000000004'));
    expect(ReadAll.parse(await all.json()).data).toEqual({ read: 1 });
    const list = List.parse(await (await ctx.vic.request('/notifications')).json()).data;
    expect(list.unread).toBe(0);
  });

  it('requires an Idempotency-Key and a valid ID on changes', async () => {
    const ctx = await team();
    const one = ctx.notifications.add(ctx.of(ctx.vic), wb, cell, 'One');
    for (const path of [`/notifications/${one.id}/read`, '/notifications/read-all']) {
      const res = await ctx.vic.request(path, { method: 'POST' });
      expect(res.status).toBe(400);
      expect((await errorOf(res)).message).toBe('errors.idempotencyKey.required');
    }
    const bad = await ctx.vic.request('/notifications/bad%20id!/read', read('read-key-0000000005'));
    expect(bad.status).toBe(400);
  });

  it('refuses changes without the session’s CSRF token', async () => {
    const ctx = await team();
    const res = await ctx.vic.request('/notifications/read-all', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'read-key-0000000006', 'X-CSRF-Token': 'forged' },
    });
    expect(res.status).toBe(403);
    expect((await errorOf(res)).message).toBe('errors.csrf.invalid');
  });
});

describe('notification email settings', () => {
  it('shows and changes the member’s email settings in this workspace', async () => {
    const ctx = await team();
    const first = await ctx.vic.request('/notifications/email');
    expect(Settings.parse(await first.json()).data).toEqual({
      enabled: true,
      locale: 'en',
      addressConfirmed: false,
      paused: false,
    });
    ctx.notifications.confirm(ctx.vic.info.user.id);
    ctx.notifications.pause(ctx.ws);
    const res = await ctx.vic.request(
      '/notifications/email',
      jsonMutation('PUT', { enabled: false, locale: 'ru' }, 'email-key-000000001'),
    );
    expect(res.status).toBe(200);
    expect(Settings.parse(await res.json()).data).toEqual({
      enabled: false,
      locale: 'ru',
      addressConfirmed: true,
      paused: true,
    });
    // Alice's settings are her own.
    const alice = Settings.parse(await (await ctx.alice.request('/notifications/email')).json());
    expect(alice.data.enabled).toBe(true);
  });

  it.each([
    ['an unknown language', { enabled: true, locale: 'de' }],
    ['a missing field', { enabled: true }],
    ['an extra field', { enabled: true, locale: 'en', email: 'x@example.com' }],
  ])('refuses %s', async (_name, body) => {
    const ctx = await team();
    const res = await ctx.vic.request(
      '/notifications/email',
      jsonMutation('PUT', body, 'email-key-000000002'),
    );
    expect(res.status).toBe(400);
  });
});

describe('one-click unsubscribe', () => {
  const token = () => randomBytes(32).toString('base64url');
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');

  it('is exempt from CSRF only for POST to an unsubscribe URL', () => {
    expect(isCsrfExempt('POST', emailUnsubscribePath(token()))).toBe(true);
    expect(isCsrfExempt('PUT', emailUnsubscribePath(token()))).toBe(false);
    expect(isCsrfExempt('POST', '/email/unsubscribe/a/b')).toBe(false);
    expect(isCsrfExempt('POST', '/notifications/read-all')).toBe(false);
  });

  it('turns off the emails of the member the email went to, without a session', async () => {
    const ctx = await team();
    const value = token();
    ctx.notifications.addToken(hash(value), ctx.of(ctx.vic));
    // As a mail program sends it: no cookie, no CSRF header, no Idempotency-Key.
    const send = () =>
      ctx.app.request(emailUnsubscribePath(value), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'List-Unsubscribe=One-Click',
      });
    const res = await send();
    expect(res.status).toBe(200);
    expect(Unsubscribed.parse(await res.json()).data).toEqual({ unsubscribed: true });
    expect((await send()).status).toBe(200);
    const vic = Settings.parse(await (await ctx.vic.request('/notifications/email')).json());
    expect(vic.data.enabled).toBe(false);
    const alice = Settings.parse(await (await ctx.alice.request('/notifications/email')).json());
    expect(alice.data.enabled).toBe(true);
  });

  it.each([
    ['an unknown token', token()],
    ['a malformed token', 'short'],
  ])('answers 404 for %s', async (_name, value) => {
    const ctx = await team();
    const res = await ctx.app.request(`/email/unsubscribe/${value}`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': ANONYMOUS_CSRF },
    });
    expect(res.status).toBe(404);
    expect((await errorOf(res)).message).toBe('errors.email.unsubscribeNotFound');
  });

  it('never unsubscribes on GET (link checkers open URLs)', async () => {
    const ctx = await team();
    const value = token();
    ctx.notifications.addToken(hash(value), ctx.of(ctx.vic));
    expect((await ctx.app.request(emailUnsubscribePath(value))).status).toBe(404);
    const vic = Settings.parse(await (await ctx.vic.request('/notifications/email')).json());
    expect(vic.data.enabled).toBe(true);
  });
});
