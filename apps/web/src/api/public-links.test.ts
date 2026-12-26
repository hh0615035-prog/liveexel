import {
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  PublicLinkId,
  WorkbookId,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { createApiClient, type FetchFunction } from './client.js';
import { publicLinksApi, publicViewApi } from './public-links.js';

const BASE = 'http://localhost:8787';
const KEY = IdempotencyKey.parse('idempotency-key-0001');
const WORKBOOK = WorkbookId.parse('wb_1');
const TOKEN = 'a'.repeat(43);
const SUMMARY = {
  id: 'pl_1',
  workbookId: 'wb_1',
  tableId: null,
  createdAt: '2026-12-26T10:00:00Z',
  expiresAt: null,
  status: 'active',
  reports: 0,
};

const answering = (data: unknown, credentials?: 'include' | 'omit') => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchFunction = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify({ data, requestId: 'req_1' }), { status: 200 }),
    );
  };
  const client = createApiClient({
    baseUrl: BASE,
    fetch,
    ...(credentials === undefined ? {} : { credentials }),
  });
  return { client, calls };
};

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
const headersOf = (init: RequestInit | undefined) => init?.headers as Record<string, string>;

describe('public links API (signed in)', () => {
  it('lists, creates with the given key and revokes, with the session cookie', async () => {
    const list = answering({ links: [SUMMARY] });
    expect(await publicLinksApi(list.client).list(WORKBOOK)).toMatchObject({ ok: true });
    expect(list.calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/public-links`);
    expect(list.calls[0]?.init.credentials).toBe('include');

    const create = answering({ link: SUMMARY, url: `https://app.example.com/view#${TOKEN}` });
    const request = { tableId: null, expiresAt: '2027-01-01T00:00:00Z' };
    expect((await publicLinksApi(create.client).create(WORKBOOK, request, KEY)).ok).toBe(true);
    expect(create.calls[0]?.init.method).toBe('POST');
    expect(bodyOf(create.calls[0]?.init)).toEqual(request);
    expect(headersOf(create.calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBe(KEY);

    const revoke = answering({ id: 'pl_1', revoked: true });
    await publicLinksApi(revoke.client).revoke(WORKBOOK, PublicLinkId.parse('pl_1'));
    expect(revoke.calls[0]?.init.method).toBe('DELETE');
    expect(revoke.calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/public-links/pl_1`);
  });

  it('refuses a created link without a valid URL', async () => {
    const create = answering({ link: SUMMARY, url: 'javascript:alert(1)' });
    const result = await publicLinksApi(create.client).create(
      WORKBOOK,
      { tableId: null, expiresAt: null },
      KEY,
    );
    expect(result.ok).toBe(false);
  });
});

describe('public view API (no cookie)', () => {
  it('reads a view and sends a report without the session cookie', async () => {
    const view = answering({ name: 'Shop', tables: [] }, 'omit');
    expect(await publicViewApi(view.client).view(TOKEN)).toMatchObject({
      ok: true,
      data: { name: 'Shop', tables: [] },
    });
    expect(view.calls[0]?.url).toBe(`${BASE}/public/${TOKEN}`);
    expect(view.calls[0]?.init.credentials).toBe('omit');

    const report = answering({ received: true }, 'omit');
    const sent = { reason: 'scam' as const, details: 'Fake prices' };
    expect((await publicViewApi(report.client).report(TOKEN, sent)).ok).toBe(true);
    expect(report.calls[0]?.url).toBe(`${BASE}/public/${TOKEN}/reports`);
    expect(report.calls[0]?.init.credentials).toBe('omit');
    expect(bodyOf(report.calls[0]?.init)).toEqual(sent);
    expect(headersOf(report.calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBeDefined();
  });

  it('refuses view data that carries more than values and styles', async () => {
    const view = answering(
      {
        name: 'Shop',
        tables: [
          {
            id: 't',
            name: 'T',
            position: { x: 0, y: 0 },
            size: { width: 10, height: 10 },
            columns: [],
            rows: [],
            cells: [
              {
                id: 'c',
                rowId: 'r',
                columnId: 'k',
                value: { type: 'empty' },
                schema: { schemaVersion: 1, nodes: [], edges: [] },
              },
            ],
          },
        ],
      },
      'omit',
    );
    expect((await publicViewApi(view.client).view(TOKEN)).ok).toBe(false);
  });
});
