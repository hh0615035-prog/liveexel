import { describe, expect, it } from 'vitest';
import { maxWebhookEventKeyLength } from './limits.js';
import {
  CreatedWebhook,
  WebhookDelivery,
  WebhookEventKey,
  WebhookSummary,
  WebhookToken,
  webhookPath,
} from './webhooks.js';

const TOKEN = 'a'.repeat(43);
const summary = {
  id: 'wh_1',
  workbookId: 'wb',
  tableId: 't',
  cellId: 'c',
  createdAt: '2026-12-26T10:00:00Z',
  lastUsedAt: null,
};

describe('webhook contracts', () => {
  it('accepts 43-character base64url tokens only', () => {
    expect(WebhookToken.safeParse(TOKEN).success).toBe(true);
    expect(WebhookToken.safeParse('A-_'.repeat(14) + 'x').success).toBe(true);
    for (const bad of [
      '',
      'a'.repeat(42),
      'a'.repeat(44),
      `${'a'.repeat(42)}=`,
      `${'a'.repeat(42)}/`,
    ]) {
      expect(WebhookToken.safeParse(bad).success).toBe(false);
    }
    expect(webhookPath(TOKEN)).toBe(`/hooks/${TOKEN}`);
  });

  it.each([
    ['a GitHub delivery ID', '72d3162e-cc78-11e3-81ab-4c9367dc0958', true],
    ['a Stripe event ID', 'evt_1NG8Du2eZvKYlo2CUI79vXWy', true],
    ['the longest key', 'k'.repeat(maxWebhookEventKeyLength), true],
    ['a key that is too long', 'k'.repeat(maxWebhookEventKeyLength + 1), false],
    ['an empty key', '', false],
    ['a key with a space', 'a b', false],
    ['a key with a line break', 'a\nb', false],
    ['a key that is not ASCII', 'ключ', false],
  ])('event key: %s', (_name, key, valid) => {
    expect(WebhookEventKey.safeParse(key).success).toBe(valid);
  });

  it('never lets a summary carry the token or its key', () => {
    expect(WebhookSummary.safeParse(summary).success).toBe(true);
    expect(WebhookSummary.safeParse({ ...summary, token: TOKEN }).success).toBe(false);
    expect(WebhookSummary.safeParse({ ...summary, signingKey: TOKEN }).success).toBe(false);
  });

  it('shows the path and signing key once, in the create answer', () => {
    const created = { webhook: summary, path: `/hooks/${TOKEN}`, signingKey: 'b'.repeat(43) };
    expect(CreatedWebhook.safeParse(created).success).toBe(true);
    expect(CreatedWebhook.safeParse({ ...created, path: '/hooks/short' }).success).toBe(false);
    expect(CreatedWebhook.safeParse({ ...created, path: `https://x/hooks/${TOKEN}` }).success).toBe(
      false,
    );
  });

  it('answers a delivery with queued or duplicate', () => {
    expect(WebhookDelivery.parse({ status: 'queued' })).toEqual({ status: 'queued' });
    expect(WebhookDelivery.safeParse({ status: 'ignored' }).success).toBe(false);
  });
});
