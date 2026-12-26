import { describe, expect, it } from 'vitest';
import { maxNotifyMessageLength } from './limits.js';
import {
  EmailLocale,
  NotificationEmailSettings,
  NotificationList,
  NotificationSummary,
  UnsubscribeToken,
  UpdateNotificationEmailRequest,
  emailUnsubscribePath,
  foreignLinksIn,
} from './notifications.js';

const APP = 'https://app.example.com';
const summary = {
  id: 'n1',
  workbookId: 'wb',
  cellId: 'c',
  message: 'Price is 12',
  email: false,
  createdAt: '2026-12-26T10:00:00Z',
  readAt: null,
};

describe('notification contracts', () => {
  it('accepts a summary with a message of at most the limit, and nothing extra', () => {
    expect(NotificationSummary.safeParse(summary).success).toBe(true);
    expect(
      NotificationSummary.safeParse({ ...summary, message: 'x'.repeat(maxNotifyMessageLength) })
        .success,
    ).toBe(true);
    for (const bad of [
      { ...summary, message: 'x'.repeat(maxNotifyMessageLength + 1) },
      { ...summary, message: '' },
      { ...summary, userId: 'u1' },
      { ...summary, readAt: 'yesterday' },
    ]) {
      expect(NotificationSummary.safeParse(bad).success).toBe(false);
    }
    expect(NotificationList.safeParse({ notifications: [summary], unread: 1 }).success).toBe(true);
    expect(NotificationList.safeParse({ notifications: [], unread: -1 }).success).toBe(false);
  });

  it('has email settings in the three template languages only', () => {
    expect(EmailLocale.options).toEqual(['en', 'ru', 'es']);
    expect(UpdateNotificationEmailRequest.safeParse({ enabled: true, locale: 'ru' }).success).toBe(
      true,
    );
    expect(UpdateNotificationEmailRequest.safeParse({ enabled: true, locale: 'de' }).success).toBe(
      false,
    );
    expect(
      UpdateNotificationEmailRequest.safeParse({ enabled: true, locale: 'en', paused: false })
        .success,
    ).toBe(false);
    expect(
      NotificationEmailSettings.safeParse({
        enabled: false,
        locale: 'es',
        addressConfirmed: true,
        paused: false,
      }).success,
    ).toBe(true);
  });

  it('builds the one-click unsubscribe path from a 43-character token', () => {
    const token = UnsubscribeToken.parse('a'.repeat(43));
    expect(emailUnsubscribePath(token)).toBe(`/email/unsubscribe/${'a'.repeat(43)}`);
    expect(UnsubscribeToken.safeParse('a'.repeat(42)).success).toBe(false);
    expect(UnsubscribeToken.safeParse(`${'a'.repeat(42)}/`).success).toBe(false);
  });
});

describe('foreignLinksIn', () => {
  it.each([
    ['plain text', 'Price went up to 12.5 today', []],
    ['a sentence with a decimal and an abbreviation', 'Total 3.14, i.e. fine', []],
    ['a link to the app', 'See https://app.example.com/workbooks/wb1', []],
    ['a bare link to the app host', 'Open app.example.com/workbooks/wb1 now', []],
    ['an https link elsewhere', 'Go to https://evil.example.net/x', ['https://evil.example.net/x']],
    ['an http link to the app host', 'http://app.example.com/x', ['http://app.example.com/x']],
    ['a www address', 'visit www.example.org today', ['www.example.org']],
    ['a bare domain', 'buy at shop.example.io/deal', ['shop.example.io/deal']],
    ['an email address', 'write to boss@example.com', ['example.com']],
    ['another scheme', 'ftp://files.example.com/a', ['ftp://files.example.com/a']],
    [
      'a lookalike subdomain',
      'https://app.example.com.evil.net/',
      ['https://app.example.com.evil.net/'],
    ],
    [
      'credentials in a link',
      'https://app.example.com@evil.net/',
      ['https://app.example.com@evil.net/'],
    ],
    ['a Cyrillic domain', 'сайт пример.рф', ['пример.рф']],
    ['a file name (errs on the safe side)', 'see report.pdf', ['report.pdf']],
  ])('finds the links in %s', (_name, text, expected) => {
    expect(foreignLinksIn(text, APP)).toEqual(expected);
  });
});
