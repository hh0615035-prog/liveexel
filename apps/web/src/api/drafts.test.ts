import {
  BranchId,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  WorkbookId,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { createApiClient, type FetchFunction } from './client.js';
import { draftsApi } from './drafts.js';

const BASE = 'http://localhost:8787';
const KEY = IdempotencyKey.parse('idempotency-key-0001');
const WORKBOOK = WorkbookId.parse('wb_1');
const BRANCH = BranchId.parse('br_1');
const SUMMARY = {
  branchId: 'br_1',
  workbookId: 'wb_1',
  name: 'Price fixes',
  authorId: 'user_1',
  authorName: 'Mia',
  status: 'submitted',
  baseRevision: 0,
  changes: 2,
  createdAt: '2026-12-26T10:00:00Z',
  submittedAt: '2026-12-26T11:00:00Z',
  decidedAt: null,
  note: null,
  mergedRevision: null,
};

const answering = (data: unknown) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchFunction = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify({ data, requestId: 'req_1' }), { status: 200 }),
    );
  };
  return { api: draftsApi(createApiClient({ baseUrl: BASE, fetch })), calls };
};

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
const headersOf = (init: RequestInit | undefined) => init?.headers as Record<string, string>;

describe('drafts API', () => {
  it("reads the member's own drafts and submits the open one with the given key", async () => {
    const mine = answering({ open: null, submitted: SUMMARY, lastDecision: null });
    expect(await mine.api.mine(WORKBOOK)).toMatchObject({ ok: true });
    expect(mine.calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/draft`);

    const submit = answering(SUMMARY);
    const result = await submit.api.submit(WORKBOOK, { name: 'Price fixes' }, KEY);
    expect(result).toMatchObject({ ok: true, data: { status: 'submitted' } });
    expect(submit.calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/draft/submit`);
    expect(submit.calls[0]?.init.method).toBe('POST');
    expect(bodyOf(submit.calls[0]?.init)).toEqual({ name: 'Price fixes' });
    expect(headersOf(submit.calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBe(KEY);
  });

  it('lists, approves with resolutions and rejects with a note', async () => {
    const list = answering({ drafts: [SUMMARY] });
    expect(await list.api.list(WORKBOOK)).toMatchObject({ ok: true });
    expect(list.calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/drafts`);

    const approve = answering({ draft: { ...SUMMARY, status: 'approved' }, revision: 3 });
    const request = {
      baseRevision: 2,
      resolutions: [{ key: 'cell:t:r:c', choice: 'main' as const }],
      note: 'ok',
    };
    expect(await approve.api.approve(WORKBOOK, BRANCH, request, KEY)).toMatchObject({
      ok: true,
      data: { revision: 3 },
    });
    expect(approve.calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/drafts/br_1/approve`);
    expect(bodyOf(approve.calls[0]?.init)).toEqual(request);
    expect(headersOf(approve.calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBe(KEY);

    const reject = answering({ ...SUMMARY, status: 'rejected', note: 'no' });
    await reject.api.reject(WORKBOOK, BRANCH, { note: 'no' }, KEY);
    expect(reject.calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/drafts/br_1/reject`);
    expect(bodyOf(reject.calls[0]?.init)).toEqual({ note: 'no' });
  });

  it('refuses an answer that is not a draft list', async () => {
    const list = answering({ drafts: [{ ...SUMMARY, status: 'merged' }] });
    expect((await list.api.list(WORKBOOK)).ok).toBe(false);
  });

  it('encodes the IDs in the path', async () => {
    const review = answering(null);
    await review.api.review(WorkbookId.parse('wb-2'), BranchId.parse('br-2'));
    expect(review.calls[0]?.url).toBe(`${BASE}/workbooks/wb-2/drafts/br-2`);
  });
});
