import { IDEMPOTENCY_KEY_HEADER, IdempotencyKey, SecretRef } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { createApiClient, type FetchFunction } from './client.js';
import { secretsApi } from './secrets.js';

const BASE = 'http://localhost:8787';
const ID = SecretRef.parse('sec_1');
const KEY = IdempotencyKey.parse('idempotency-key-0001');
const SUMMARY = {
  id: 'sec_1',
  name: 'Weather API',
  createdAt: '2026-12-23T10:00:00Z',
  updatedAt: '2026-12-23T10:00:00Z',
  lastUsedAt: null,
};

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
  return { api: secretsApi(client), calls };
};

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
const headersOf = (init: RequestInit | undefined) => init?.headers as Record<string, string>;

describe('secrets API', () => {
  it('lists the secrets (metadata only)', async () => {
    const { api, calls } = answering({ secrets: [SUMMARY] });
    expect(await api.list()).toEqual({
      ok: true,
      data: { secrets: [SUMMARY] },
      requestId: 'req_1',
    });
    expect(calls.map(({ url, init }) => [init.method, url])).toEqual([['GET', `${BASE}/secrets`]]);
  });

  it('creates a secret with the given Idempotency-Key', async () => {
    const { api, calls } = answering(SUMMARY);
    const result = await api.create({ name: 'Weather API', value: 'typed value' }, KEY);
    expect(result).toMatchObject({ ok: true, data: SUMMARY });
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.url).toBe(`${BASE}/secrets`);
    expect(bodyOf(calls[0]?.init)).toEqual({ name: 'Weather API', value: 'typed value' });
    expect(headersOf(calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBe(KEY);
  });

  it('replaces a value and deletes a secret by its id', async () => {
    const replaced = answering(SUMMARY);
    expect((await replaced.api.replace(ID, 'new value')).ok).toBe(true);
    expect(replaced.calls[0]?.init.method).toBe('PUT');
    expect(replaced.calls[0]?.url).toBe(`${BASE}/secrets/sec_1`);
    expect(bodyOf(replaced.calls[0]?.init)).toEqual({ value: 'new value' });

    const removed = answering({ id: 'sec_1', deleted: true });
    expect(await removed.api.remove(ID)).toMatchObject({ ok: true, data: { deleted: true } });
    expect(removed.calls[0]?.init.method).toBe('DELETE');
    expect(removed.calls[0]?.url).toBe(`${BASE}/secrets/sec_1`);
  });

  it('refuses an answer that carries anything besides metadata', async () => {
    const { api } = answering({ ...SUMMARY, value: 'leaked' });
    expect((await api.create({ name: 'A', value: 'leaked' }, KEY)).ok).toBe(false);
  });
});
