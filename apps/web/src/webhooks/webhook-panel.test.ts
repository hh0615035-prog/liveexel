import { WebhookId } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { apiError, failed } from '../session/testing.js';
import { answered, counterKeys } from '../workbook/server-testing.js';
import { createWebhookPanelStore, isWebhooksDisabled } from './webhook-panel.js';
import {
  CELL,
  HOOK,
  SIGNING_KEY,
  TOKEN,
  USED,
  WORKBOOK,
  fakeWebhooksApi,
} from './webhooks-testing.js';

const setup = (server: ReturnType<typeof fakeWebhooksApi>) =>
  createWebhookPanelStore({
    api: server.api,
    workbookId: WORKBOOK,
    cellId: CELL,
    newKey: counterKeys(),
  });

const CREATED = { webhook: HOOK, path: `/hooks/${TOKEN}`, signingKey: SIGNING_KEY };

describe('webhook panel store', () => {
  it("starts loading, then holds the cell's tokens", async () => {
    const server = fakeWebhooksApi({ list: () => answered({ webhooks: [HOOK, USED] }) });
    const store = setup(server);
    expect(store.getState().list).toEqual({ status: 'loading' });
    await store.refresh();
    expect(store.getState().list).toEqual({ status: 'ready', data: [HOOK, USED] });
    expect(server.calls).toEqual([{ method: 'list', workbookId: WORKBOOK, cellId: CELL }]);
  });

  it('knows when the server has webhooks turned off', async () => {
    const off = apiError('NOT_FOUND', 'errors.webhook.disabled');
    const store = setup(fakeWebhooksApi({ list: () => Promise.resolve(failed(off, 404)) }));
    await store.refresh();
    expect(store.getState().list).toEqual({ status: 'disabled' });
    expect(isWebhooksDisabled(off)).toBe(true);
    expect(isWebhooksDisabled(apiError('NOT_FOUND', 'errors.notFound'))).toBe(false);
    expect(isWebhooksDisabled({ kind: 'network' })).toBe(false);
  });

  it('holds other list failures as errors', async () => {
    const store = setup(
      fakeWebhooksApi({ list: () => Promise.resolve(failed({ kind: 'network' }, 0)) }),
    );
    await store.refresh();
    expect(store.getState().list).toEqual({ status: 'error', error: { kind: 'network' } });
  });

  it('creates a token, reveals its URL and signing key once, then reloads', async () => {
    const server = fakeWebhooksApi({
      create: () => answered(CREATED),
      list: () => answered({ webhooks: [HOOK] }),
    });
    const store = setup(server);
    const pending = store.create();
    expect(store.getState().busy).toBe(true);
    expect(await pending).toBe(true);
    expect(server.calls.map((c) => c.method)).toEqual(['create', 'list']);
    expect(server.calls[0]).toMatchObject({ key: 'idempotency-key-0001' });
    expect(store.getState().revealed).toEqual({
      id: HOOK.id,
      url: `https://api.example.com/hooks/${TOKEN}`,
      signingKey: SIGNING_KEY,
    });
    store.dismissRevealed();
    expect(JSON.stringify(store.getState())).not.toContain(TOKEN);
    expect(JSON.stringify(store.getState())).not.toContain(SIGNING_KEY);
  });

  it('reuses the key of a create that got no answer, and a new one after an answer', async () => {
    let answers = 0;
    const server = fakeWebhooksApi({
      create: () => {
        answers += 1;
        return Promise.resolve(
          answers === 1
            ? failed({ kind: 'network' }, 0)
            : failed(apiError('CONFLICT', 'errors.webhook.shownOnce'), 409),
        );
      },
    });
    const store = setup(server);
    expect(await store.create()).toBe(false);
    expect(await store.create()).toBe(false);
    expect(store.getState().error).toEqual(apiError('CONFLICT', 'errors.webhook.shownOnce'));
    expect(await store.create()).toBe(false);
    expect(server.calls.map((c) => (c.method === 'create' ? c.key : c.method))).toEqual([
      'idempotency-key-0001',
      'idempotency-key-0001',
      'idempotency-key-0002',
    ]);
    store.dismissError();
    expect(store.getState().error).toBeUndefined();
  });

  it('revokes a token, forgets it if it was revealed, then reloads', async () => {
    const server = fakeWebhooksApi({
      create: () => answered(CREATED),
      revoke: (_w, _c, id) => answered({ id, revoked: true as const }),
      list: () => answered({ webhooks: [] }),
    });
    const store = setup(server);
    await store.create();
    expect(await store.revoke(HOOK.id)).toBe(true);
    expect(store.getState().revealed).toBeUndefined();
    expect(server.calls.at(-2)).toEqual({
      method: 'revoke',
      workbookId: WORKBOOK,
      cellId: CELL,
      id: HOOK.id,
    });
    expect(store.getState().list).toEqual({ status: 'ready', data: [] });
  });

  it('keeps a refused revoke and does not reload', async () => {
    const refusal = apiError('FORBIDDEN', 'errors.auth.forbidden');
    const server = fakeWebhooksApi({ revoke: () => Promise.resolve(failed(refusal, 403)) });
    const store = setup(server);
    expect(await store.revoke(WebhookId.parse('wh_1'))).toBe(false);
    expect(store.getState()).toMatchObject({ busy: false, error: refusal });
    expect(server.calls.map((c) => c.method)).toEqual(['revoke']);
  });
});
