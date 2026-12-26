import { IDEMPOTENCY_KEY_HEADER, NotificationId } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { createApiClient, type FetchFunction } from './client.js';
import { notificationsApi } from './notifications.js';

const BASE = 'http://localhost:8787';
const NOTE = {
  id: 'n_1',
  workbookId: 'wb_1',
  cellId: 'order-total-1',
  message: 'Stock is low',
  email: true,
  createdAt: '2026-12-26T10:00:00Z',
  readAt: null,
};
const SETTINGS = { enabled: true, locale: 'ru', addressConfirmed: true, paused: false };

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
  return { api: notificationsApi(client), calls };
};

const headersOf = (init: RequestInit | undefined) => init?.headers as Record<string, string>;

describe('notifications API', () => {
  it('lists the notifications', async () => {
    const { api, calls } = answering({ notifications: [NOTE], unread: 1 });
    expect(await api.list()).toMatchObject({
      ok: true,
      data: { notifications: [NOTE], unread: 1 },
    });
    expect(calls.map(({ url, init }) => [init.method, url])).toEqual([
      ['GET', `${BASE}/notifications`],
    ]);
  });

  it('marks one or all read with an Idempotency-Key and the CSRF token', async () => {
    const one = answering({ id: 'n_1', read: true });
    expect(await one.api.markRead(NotificationId.parse('n_1'))).toMatchObject({ ok: true });
    expect(one.calls[0]?.url).toBe(`${BASE}/notifications/n_1/read`);
    expect(one.calls[0]?.init.method).toBe('POST');
    expect(headersOf(one.calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBeTruthy();
    expect(headersOf(one.calls[0]?.init)['X-CSRF-Token']).toBe('csrf-1');
    const all = answering({ read: 3 });
    expect(await all.api.markAllRead()).toMatchObject({ ok: true, data: { read: 3 } });
    expect(all.calls[0]?.url).toBe(`${BASE}/notifications/read-all`);
  });

  it('reads and changes the email settings', async () => {
    const read = answering(SETTINGS);
    expect(await read.api.emailSettings()).toMatchObject({ ok: true, data: SETTINGS });
    expect(read.calls[0]?.url).toBe(`${BASE}/notifications/email`);
    const change = answering({ ...SETTINGS, enabled: false });
    await change.api.updateEmailSettings({ enabled: false, locale: 'ru' });
    expect(change.calls[0]?.init.method).toBe('PUT');
    expect(
      JSON.parse(
        typeof change.calls[0]?.init.body === 'string' ? change.calls[0].init.body : 'null',
      ),
    ).toEqual({
      enabled: false,
      locale: 'ru',
    });
  });

  it('refuses an answer that does not match the contract', async () => {
    const { api } = answering({ notifications: [{ ...NOTE, message: '' }], unread: 1 });
    expect((await api.list()).ok).toBe(false);
  });
});
