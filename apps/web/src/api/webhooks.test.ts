import {
  CellId,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  WebhookId,
  WorkbookId,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { createApiClient, type FetchFunction } from './client.js';
import { webhooksApi } from './webhooks.js';

const BASE = 'http://localhost:8787';
const WORKBOOK = WorkbookId.parse('wb_1');
const CELL = CellId.parse('order-total-1');
const KEY = IdempotencyKey.parse('idempotency-key-0001');
const TOKEN = 'A'.repeat(43);
const SUMMARY = {
  id: 'wh_1',
  workbookId: 'wb_1',
  tableId: 'order',
  cellId: 'order-total-1',
  createdAt: '2026-12-26T10:00:00Z',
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
  return { api: webhooksApi(client), calls };
};

const headersOf = (init: RequestInit | undefined) => init?.headers as Record<string, string>;
const CELL_URL = `${BASE}/workbooks/wb_1/cells/order-total-1/webhooks`;

describe('webhooks API', () => {
  it("lists a cell's tokens", async () => {
    const { api, calls } = answering({ webhooks: [SUMMARY] });
    expect(await api.list(WORKBOOK, CELL)).toMatchObject({
      ok: true,
      data: { webhooks: [SUMMARY] },
    });
    expect(calls.map(({ url, init }) => [init.method, url])).toEqual([['GET', CELL_URL]]);
  });

  it('creates a token with the given Idempotency-Key and no body', async () => {
    const created = { webhook: SUMMARY, path: `/hooks/${TOKEN}`, signingKey: 'k'.repeat(43) };
    const { api, calls } = answering(created);
    expect(await api.create(WORKBOOK, CELL, KEY)).toMatchObject({ ok: true, data: created });
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.url).toBe(CELL_URL);
    expect(calls[0]?.init.body).toBeNull();
    expect(headersOf(calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBe(KEY);
  });

  it('refuses a created answer without a well-formed path', async () => {
    const { api } = answering({ webhook: SUMMARY, path: '/elsewhere', signingKey: 'k'.repeat(43) });
    expect(await api.create(WORKBOOK, CELL, KEY)).toMatchObject({
      ok: false,
      error: { kind: 'badResponse' },
    });
  });

  it('revokes a token by its id and builds absolute hook URLs', async () => {
    const { api, calls } = answering({ id: 'wh_1', revoked: true });
    expect((await api.revoke(WORKBOOK, CELL, WebhookId.parse('wh_1'))).ok).toBe(true);
    expect(calls[0]?.init.method).toBe('DELETE');
    expect(calls[0]?.url).toBe(`${CELL_URL}/wh_1`);
    expect(api.hookUrl(`/hooks/${TOKEN}`)).toBe(`${BASE}/hooks/${TOKEN}`);
  });
});
