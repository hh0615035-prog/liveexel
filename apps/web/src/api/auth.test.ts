import { CSRF_TOKEN_HEADER, IDEMPOTENCY_KEY_HEADER } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { authApi } from './auth.js';
import { createApiClient, type FetchFunction } from './client.js';

const BASE = 'http://localhost:8787';
const session = {
  user: { id: 'u1', email: 'ada@example.com', displayName: '' },
  workspace: { id: 'w1', name: 'Ada' },
  role: 'member',
  csrfToken: 'csrf-1',
};

const answering = (data: unknown) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchFunction = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify({ data, requestId: 'req_1' }), { status: 200 }),
    );
  };
  return { api: authApi(createApiClient({ baseUrl: BASE, fetch })), calls };
};

describe('auth API', () => {
  it('starts single sign-on at the API', () => {
    expect(answering(session).api.loginUrl).toBe(`${BASE}/auth/login`);
  });

  it('reads the session', async () => {
    const { api, calls } = answering(session);
    expect(await api.getSession()).toEqual({ ok: true, data: session, requestId: 'req_1' });
    expect(calls.map(({ url, init }) => [init.method, url])).toEqual([
      ['GET', `${BASE}/auth/session`],
    ]);
  });

  it('signs in for development with the email address only', async () => {
    const { api, calls } = answering(session);
    expect((await api.devLogin({ email: 'ada@example.com' })).ok).toBe(true);
    expect(calls[0]?.url).toBe(`${BASE}/auth/dev-login`);
    expect(calls[0]?.init.body).toBe('{"email":"ada@example.com"}');
  });

  it('logs out with the CSRF token of the session and an Idempotency-Key', async () => {
    const { api, calls } = answering({ signedOut: true });
    api.setCsrfToken('csrf-1');
    expect(await api.logout()).toEqual({ ok: true, data: { signedOut: true }, requestId: 'req_1' });
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.url).toBe(`${BASE}/auth/logout`);
    expect(headers[CSRF_TOKEN_HEADER]).toBe('csrf-1');
    expect(headers[IDEMPOTENCY_KEY_HEADER]).toBeDefined();
  });

  it('rejects a logout answer of the wrong shape', async () => {
    const { api } = answering({ signedOut: false });
    expect(await api.logout()).toMatchObject({ ok: false, error: { kind: 'badResponse' } });
  });
});
