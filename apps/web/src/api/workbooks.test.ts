import { CSRF_TOKEN_HEADER, IDEMPOTENCY_KEY_HEADER, WorkbookId } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { counterKeys } from '../workbook/server-testing.js';
import { setQuantity } from '../workbook/test-kit.js';
import { createApiClient, type FetchFunction } from './client.js';
import { workbooksApi } from './workbooks.js';

const BASE = 'http://localhost:8787';
const ID = WorkbookId.parse('wb_1');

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
  return { api: workbooksApi(client), calls };
};

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
const headersOf = (init: RequestInit | undefined) => init?.headers as Record<string, string>;

describe('workbooks API', () => {
  it('lists the workbooks', async () => {
    const summary = { id: 'wb-1', name: 'Q1', revision: 2, updatedAt: '2026-12-23T10:00:00Z' };
    const { api, calls } = answering({ workbooks: [summary] });
    expect(await api.list()).toEqual({
      ok: true,
      data: { workbooks: [summary] },
      requestId: 'req_1',
    });
    expect(calls.map(({ url, init }) => [init.method, url])).toEqual([
      ['GET', `${BASE}/workbooks`],
    ]);
  });

  it('creates a workbook from the full workbook, with the CSRF token', async () => {
    const { api, calls } = answering({ id: 'wb-2', name: 'Sample order', revision: 0 });
    expect((await api.create(sampleWorkbook)).ok).toBe(true);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.url).toBe(`${BASE}/workbooks`);
    expect(bodyOf(calls[0]?.init)).toEqual(sampleWorkbook);
    expect(headersOf(calls[0]?.init)[CSRF_TOKEN_HEADER]).toBe('csrf-1');
  });

  it('loads and deletes one workbook by its ID', async () => {
    const loaded = answering({ workbook: sampleWorkbook });
    expect(await loaded.api.get(ID)).toMatchObject({
      ok: true,
      data: { workbook: sampleWorkbook },
    });
    expect(loaded.calls[0]?.url).toBe(`${BASE}/workbooks/wb_1`);

    const removed = answering({ id: 'wb_1', deleted: true });
    expect((await removed.api.remove(ID)).ok).toBe(true);
    expect(removed.calls[0]?.init.method).toBe('DELETE');
    expect(removed.calls[0]?.url).toBe(`${BASE}/workbooks/wb_1`);
  });

  it('sends a batch with its base revision and its own Idempotency-Key', async () => {
    const { api, calls } = answering({ revision: 5, values: [], errors: [], pending: [] });
    const key = counterKeys()();
    const request = { baseRevision: 4, operations: [setQuantity('2', '4')] };
    expect(await api.sendOperations(ID, request, key)).toEqual({
      ok: true,
      data: { revision: 5, values: [], errors: [], pending: [] },
      requestId: 'req_1',
    });
    expect(calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/operations`);
    expect(bodyOf(calls[0]?.init)).toEqual(request);
    expect(headersOf(calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBe(key);
  });

  it('rejects an answer that does not match the contracts', async () => {
    const { api } = answering({ revision: -1 });
    const result = await api.sendOperations(
      ID,
      { baseRevision: 0, operations: [setQuantity('2', '4')] },
      counterKeys()(),
    );
    expect(result).toMatchObject({ ok: false, error: { kind: 'badResponse' } });
  });
});

describe('workbook values API', () => {
  it('asks for the values changed since a values version', async () => {
    const { api, calls } = answering({
      valuesVersion: 7,
      revision: 2,
      cells: [
        {
          cellId: 'rate',
          value: { type: 'number', value: '1.5' },
          errors: ['TIMEOUT'],
          unavailableSince: '2026-12-25T10:00:00.000Z',
        },
      ],
    });
    const result = await api.values(ID, 5);
    expect(result).toMatchObject({ ok: true, data: { valuesVersion: 7, revision: 2 } });
    expect(calls.map(({ url, init }) => [init.method, url])).toEqual([
      ['GET', `${BASE}/workbooks/wb_1/values?since=5`],
    ]);
  });
});
