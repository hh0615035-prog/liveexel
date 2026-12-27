import {
  CellId,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  SnapshotId,
  TableId,
  WorkbookId,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { createApiClient, type FetchFunction } from './client.js';
import { historyApi } from './history.js';

const BASE = 'http://localhost:8787';
const KEY = IdempotencyKey.parse('idempotency-key-0001');
const WORKBOOK = WorkbookId.parse('wb_1');
const SNAPSHOT = {
  id: 'sn_1',
  workbookId: 'wb_1',
  name: 'Before',
  revision: 3,
  createdBy: 'user_1',
  createdByName: 'Mia',
  createdAt: '2026-12-26T10:00:00Z',
};

const answering = (data: unknown) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchFunction = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify({ data, requestId: 'req_1' }), { status: 200 }),
    );
  };
  return { api: historyApi(createApiClient({ baseUrl: BASE, fetch })), calls };
};

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
const headersOf = (init: RequestInit | undefined) => init?.headers as Record<string, string>;

describe('history API', () => {
  it('lists snapshots and takes one with the given key', async () => {
    const list = answering({ snapshots: [SNAPSHOT] });
    expect(await list.api.snapshots(WORKBOOK)).toMatchObject({ ok: true });
    expect(list.calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/snapshots`);

    const take = answering(SNAPSHOT);
    expect(await take.api.createSnapshot(WORKBOOK, { name: 'Before' }, KEY)).toMatchObject({
      ok: true,
      data: { name: 'Before' },
    });
    expect(take.calls[0]?.init.method).toBe('POST');
    expect(bodyOf(take.calls[0]?.init)).toEqual({ name: 'Before' });
    expect(headersOf(take.calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBe(KEY);
  });

  it('rolls back to a snapshot', async () => {
    const back = answering({ revision: 5, restoredRevision: 3, undone: 2 });
    const request = {
      baseRevision: 4,
      target: { kind: 'snapshot' as const, snapshotId: SnapshotId.parse('sn_1') },
    };
    expect(await back.api.rollback(WORKBOOK, request, KEY)).toMatchObject({
      ok: true,
      data: { revision: 5 },
    });
    expect(back.calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/rollback`);
    expect(bodyOf(back.calls[0]?.init)).toEqual(request);
  });

  it('pages the change history', async () => {
    const page = answering({ revisions: [], nextBefore: null });
    await page.api.changes(WORKBOOK);
    await page.api.changes(WORKBOOK, 12);
    expect(page.calls.map((c) => c.url)).toEqual([
      `${BASE}/workbooks/wb_1/history`,
      `${BASE}/workbooks/wb_1/history?before=12`,
    ]);
  });

  it('reads the past values of a cell, its IDs escaped', async () => {
    const past = answering({ tableId: 't 1', cellId: 'c/1', entries: [] });
    const result = await past.api.cellHistory(WORKBOOK, TableId.parse('t1'), CellId.parse('c-1'));
    expect(past.calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/tables/t1/cells/c-1/history`);
    // The answer must match the contract: these IDs are not valid ones.
    expect(result.ok).toBe(false);
  });
});
