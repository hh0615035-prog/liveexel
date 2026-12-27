import {
  ColumnId,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  RowId,
  TableId,
  WorkbookId,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { aiApi } from './ai.js';
import { createApiClient, type FetchFunction } from './client.js';

const BASE = 'http://localhost:8787';
const KEY = IdempotencyKey.parse('idempotency-key-0001');
const WORKBOOK = WorkbookId.parse('wb_1');
const REQUEST = {
  tableId: TableId.parse('t1'),
  rowId: RowId.parse('r1'),
  columnId: ColumnId.parse('c1'),
  description: 'Sum of the prices',
};

const answering = (data: unknown, status = 200) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchFunction = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify(status === 200 ? { data, requestId: 'req_1' } : data), {
        status,
      }),
    );
  };
  return { api: aiApi(createApiClient({ baseUrl: BASE, fetch })), calls };
};

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
const headersOf = (init: RequestInit | undefined) => init?.headers as Record<string, string>;

describe('AI API', () => {
  it('asks for a schema with the description and the given key', async () => {
    const ok = {
      status: 'ok',
      schema: { schemaVersion: 1, nodes: [], edges: [] },
      attempts: 1,
      tokens: { input: 1, output: 2 },
    };
    const { api, calls } = answering(ok);
    expect(await api.generateSchema(WORKBOOK, REQUEST, KEY)).toMatchObject({ ok: true, data: ok });
    expect(calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/ai/schema`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(bodyOf(calls[0]?.init)).toEqual(REQUEST);
    expect(headersOf(calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBe(KEY);
  });

  it('reads the problems of a failed generation', async () => {
    const failed = {
      status: 'failed',
      problems: [{ stage: 'json', code: 'notJson' }],
      lastAttempt: 'no',
      attempts: 3,
      tokens: { input: 1, output: 2 },
    };
    const { api } = answering(failed);
    expect(await api.generateSchema(WORKBOOK, REQUEST)).toMatchObject({ ok: true, data: failed });
  });

  it('refuses an answer that is not a generated schema', async () => {
    const { api } = answering({ status: 'applied' });
    expect(await api.generateSchema(WORKBOOK, REQUEST)).toMatchObject({
      ok: false,
      error: { kind: 'badResponse' },
    });
  });
});
