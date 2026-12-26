import {
  PublicLinkId,
  PublicLinkSummary,
  TableId,
  WorkbookId,
  maxPublicLinkExpiryDays,
  type CreatePublicLinkRequest,
  type IdempotencyKey,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '../api/client.js';
import type { PublicLinksApi } from '../api/public-links.js';
import { apiError, failed, ok } from '../session/testing.js';
import { counterKeys } from '../workbook/server-testing.js';
import { EXPIRY_CHOICES, createRequestOf, createShareLinksStore } from './share-links.js';

const WORKBOOK = WorkbookId.parse('wb_1');
const LINK = PublicLinkSummary.parse({
  id: 'pl_1',
  workbookId: 'wb_1',
  tableId: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  expiresAt: null,
  status: 'active',
  reports: 0,
});
const URL_1 = 'https://app.example.com/view#AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const WHOLE: CreatePublicLinkRequest = { tableId: null, expiresAt: null };

type Call =
  | { readonly method: 'list' }
  | { readonly method: 'create'; readonly request: CreatePublicLinkRequest; readonly key: string }
  | { readonly method: 'revoke'; readonly id: string };

const fakeApi = (answers: {
  readonly create?: () => ApiResult<{ link: PublicLinkSummary; url: string }>;
  readonly revoke?: () => ApiResult<{ id: PublicLinkId; revoked: true }>;
  readonly list?: () => ApiResult<{ links: PublicLinkSummary[] }>;
}) => {
  const calls: Call[] = [];
  const api: PublicLinksApi = {
    list: (workbookId) => {
      expect(workbookId).toBe(WORKBOOK);
      calls.push({ method: 'list' });
      return Promise.resolve(answers.list?.() ?? ok({ links: [LINK] }));
    },
    create: (workbookId, request, key: IdempotencyKey) => {
      expect(workbookId).toBe(WORKBOOK);
      calls.push({ method: 'create', request, key });
      return Promise.resolve(answers.create?.() ?? ok({ link: LINK, url: URL_1 }));
    },
    revoke: (workbookId, id) => {
      expect(workbookId).toBe(WORKBOOK);
      calls.push({ method: 'revoke', id });
      return Promise.resolve(answers.revoke?.() ?? ok({ id, revoked: true as const }));
    },
  };
  return { api, calls };
};

const setup = (server: ReturnType<typeof fakeApi>) =>
  createShareLinksStore({ api: server.api, workbookId: WORKBOOK, newKey: counterKeys() });

describe('createRequestOf', () => {
  const now = Date.parse('2026-12-26T12:00:00.000Z');

  it('shares the whole workbook or one table, until revoked or for some days', () => {
    expect(createRequestOf(null, 'never', now)).toEqual({ tableId: null, expiresAt: null });
    const table = TableId.parse('t_1');
    expect(createRequestOf(table, '7', now)).toEqual({
      tableId: table,
      expiresAt: '2027-01-02T12:00:00.000Z',
    });
  });

  it('offers no expiry longer than the limit', () => {
    expect(EXPIRY_CHOICES.at(-1)).toBe(String(maxPublicLinkExpiryDays));
    for (const choice of EXPIRY_CHOICES.filter((c) => c !== 'never')) {
      expect(Number(choice)).toBeLessThanOrEqual(maxPublicLinkExpiryDays);
    }
  });
});

describe('share links store', () => {
  it('loads the links', async () => {
    const server = fakeApi({});
    const store = setup(server);
    expect(store.getState().list).toEqual({ status: 'loading' });
    await store.refresh();
    expect(store.getState().list).toEqual({ status: 'ready', data: [LINK] });
  });

  it('holds a list error', async () => {
    const server = fakeApi({ list: () => failed({ kind: 'network' }, 0) });
    const store = setup(server);
    await store.refresh();
    expect(store.getState().list).toEqual({ status: 'error', error: { kind: 'network' } });
  });

  it('reveals a created link once, then reloads the list', async () => {
    const server = fakeApi({});
    const store = setup(server);
    await store.refresh();
    expect(await store.create(WHOLE)).toBe(true);
    expect(store.getState()).toMatchObject({
      busy: false,
      error: undefined,
      revealed: { id: LINK.id, url: URL_1 },
    });
    expect(server.calls.map((call) => call.method)).toEqual(['list', 'create', 'list']);
    store.dismissRevealed();
    expect(store.getState().revealed).toBeUndefined();
  });

  it('retries an unanswered create with the same key, and a new body with a new key', async () => {
    let answer: ApiResult<{ link: PublicLinkSummary; url: string }> = failed(
      { kind: 'network' },
      0,
    );
    const server = fakeApi({ create: () => answer });
    const store = setup(server);
    expect(await store.create(WHOLE)).toBe(false);
    expect(store.getState().error).toEqual({ kind: 'network' });
    answer = failed(apiError('CONFLICT', 'errors.publicLink.shownOnce'), 409);
    expect(await store.create(WHOLE)).toBe(false);
    answer = ok({ link: LINK, url: URL_1 });
    expect(await store.create({ tableId: TableId.parse('t_1'), expiresAt: null })).toBe(true);
    const keys = server.calls.flatMap((call) => (call.method === 'create' ? [call.key] : []));
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('revokes a link, hides it when it was the shown one, and reloads', async () => {
    const server = fakeApi({});
    const store = setup(server);
    await store.create(WHOLE);
    expect(await store.revoke(LINK.id)).toBe(true);
    expect(store.getState().revealed).toBeUndefined();
    expect(server.calls.at(-2)).toEqual({ method: 'revoke', id: LINK.id });
    expect(server.calls.at(-1)).toEqual({ method: 'list' });
  });

  it('keeps a revoke error until dismissed', async () => {
    const error = apiError('NOT_FOUND', 'errors.publicLink.notFound');
    const server = fakeApi({ revoke: () => failed(error, 404) });
    const store = setup(server);
    expect(await store.revoke(PublicLinkId.parse('pl_2'))).toBe(false);
    expect(store.getState()).toMatchObject({ busy: false, error });
    store.dismissError();
    expect(store.getState().error).toBeUndefined();
  });
});
