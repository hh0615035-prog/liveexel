// Test helpers for the webhook panel: a fake WebhooksApi whose answers the test scripts. It
// records every call, so tests can check what was sent.
import { CellId, WebhookSummary, WorkbookId, type IdempotencyKey } from '@livetables/contracts';
import type { WebhooksApi } from '../api/webhooks.js';
import { never } from '../workbook/server-testing.js';

export type WebhookCall =
  | { readonly method: 'list'; readonly workbookId: string; readonly cellId: string }
  | {
      readonly method: 'create';
      readonly workbookId: string;
      readonly cellId: string;
      readonly key: IdempotencyKey;
    }
  | {
      readonly method: 'revoke';
      readonly workbookId: string;
      readonly cellId: string;
      readonly id: string;
    };

type Handlers = { -readonly [K in Exclude<keyof WebhooksApi, 'hookUrl'>]?: WebhooksApi[K] };

export const WORKBOOK = WorkbookId.parse('wb_1');
export const CELL = CellId.parse('order-total-1');
export const TOKEN = 'T'.repeat(43);
export const SIGNING_KEY = 'S'.repeat(43);

export const HOOK: WebhookSummary = WebhookSummary.parse({
  id: 'wh_1',
  workbookId: 'wb_1',
  tableId: 'order',
  cellId: 'order-total-1',
  createdAt: '2026-12-26T09:30:00Z',
  lastUsedAt: null,
});

export const USED: WebhookSummary = WebhookSummary.parse({
  ...HOOK,
  id: 'wh_2',
  lastUsedAt: '2026-12-26T10:00:00Z',
});

/** A fake WebhooksApi on https://api.example.com: every call is recorded, then answered. */
export const fakeWebhooksApi = (handlers: Handlers = {}) => {
  const calls: WebhookCall[] = [];
  const api: WebhooksApi = {
    list: (workbookId, cellId) => {
      calls.push({ method: 'list', workbookId, cellId });
      return handlers.list?.(workbookId, cellId) ?? never();
    },
    create: (workbookId, cellId, key) => {
      calls.push({ method: 'create', workbookId, cellId, key });
      return handlers.create?.(workbookId, cellId, key) ?? never();
    },
    revoke: (workbookId, cellId, id) => {
      calls.push({ method: 'revoke', workbookId, cellId, id });
      return handlers.revoke?.(workbookId, cellId, id) ?? never();
    },
    hookUrl: (path) => `https://api.example.com${path}`,
  };
  return { api, calls };
};
