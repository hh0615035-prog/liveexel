import { CSRF_TOKEN_HEADER, IDEMPOTENCY_KEY_HEADER } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { NO_SESSION_CSRF_VALUE, createApiClient, type FetchFunction } from './client.js';
import { observabilityApi } from './observability.js';

const BASE = 'http://localhost:8787';

const answering = (data: unknown) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchFunction = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify({ data, requestId: 'req_1' }), { status: 200 }),
    );
  };
  const client = createApiClient({ baseUrl: BASE, fetch, credentials: 'omit' });
  return { api: observabilityApi(client), calls };
};

const headersOf = (init: RequestInit | undefined) => init?.headers as Record<string, string>;

describe('observability API', () => {
  it('reads the service status without cookies', async () => {
    const { api, calls } = answering({ banner: 'Saving is slow.' });
    const result = await api.status();
    expect(result).toMatchObject({ ok: true, data: { banner: 'Saving is slow.' } });
    expect(calls[0]?.url).toBe(`${BASE}/status`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.credentials).toBe('omit');
  });

  it('refuses a status that is not the contract', async () => {
    const { api } = answering({ banner: '' });
    expect((await api.status()).ok).toBe(false);
  });

  it('sends an error report with an Idempotency-Key, without a session', async () => {
    const { api, calls } = answering({ received: true });
    const report = {
      kind: 'error' as const,
      name: 'TypeError',
      message: 'x is undefined',
      path: '/workbooks/wb_1',
      occurredAt: '2026-12-28T10:00:00.000Z',
    };
    expect(await api.reportError(report)).toMatchObject({ ok: true, data: { received: true } });
    expect(calls[0]?.url).toBe(`${BASE}/client-errors`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.credentials).toBe('omit');
    const body = calls[0]?.init.body;
    expect(typeof body === 'string' ? (JSON.parse(body) as unknown) : undefined).toEqual(report);
    const headers = headersOf(calls[0]?.init);
    expect(headers[IDEMPOTENCY_KEY_HEADER]).toMatch(/.{16,}/);
    expect(headers[CSRF_TOKEN_HEADER]).toBe(NO_SESSION_CSRF_VALUE);
  });
});
