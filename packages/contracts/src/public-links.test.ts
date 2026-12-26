import { describe, expect, it } from 'vitest';
import { maxAbuseReportDetailsLength, maxPublicLinkExpiryDays } from './limits.js';
import {
  AbuseReportReceipt,
  AbuseReportRequest,
  CreatePublicLinkRequest,
  CreatedPublicLink,
  PUBLIC_ROBOTS,
  PUBLIC_VIEW_PATH,
  PublicLinkList,
  PublicLinkToken,
  PublicView,
  publicLinkExpiryProblem,
  publicLinkTokenOf,
  publicViewLink,
  publicViewPath,
} from './public-links.js';

const TOKEN = 'b'.repeat(43);
const NOW = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;

const summary = {
  id: 'pl_1',
  workbookId: 'wb1',
  tableId: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  expiresAt: null,
  status: 'active',
  reports: 0,
};

const table = {
  id: 't1',
  name: 'Prices',
  position: { x: 0, y: 0 },
  size: { width: 400, height: 300 },
  columns: [{ id: 'c1', name: 'Price', type: 'number', width: 120 }],
  rows: [{ id: 'r1' }],
  cells: [
    {
      id: 'cell1',
      rowId: 'r1',
      columnId: 'c1',
      value: { type: 'number', value: '3' },
      style: { bold: true },
    },
  ],
};

describe('public link tokens and links', () => {
  it.each([
    ['43 base64url characters', TOKEN, true],
    ['with - and _', `${'A1-_'.repeat(10)}xyz`, true],
    ['too short', 'b'.repeat(42), false],
    ['too long', 'b'.repeat(44), false],
    ['padding', `${'b'.repeat(42)}=`, false],
    ['dot', `${'b'.repeat(42)}.`, false],
    ['empty', '', false],
  ])('PublicLinkToken: %s', (_case, value, valid) => {
    expect(PublicLinkToken.safeParse(value).success).toBe(valid);
  });

  it('puts the token in the fragment of the app link, never in its path', () => {
    expect(publicViewLink('https://app.example.com', TOKEN)).toBe(
      `https://app.example.com${PUBLIC_VIEW_PATH}#${TOKEN}`,
    );
    expect(publicViewLink('https://app.example.com/', TOKEN)).toBe(
      `https://app.example.com/view#${TOKEN}`,
    );
  });

  it.each([
    [`#${TOKEN}`, TOKEN],
    [TOKEN, TOKEN],
    ['', null],
    ['#', null],
    [`#${TOKEN}x`, null],
    ['#../../etc', null],
  ])('reads the token of fragment %j', (fragment, token) => {
    expect(publicLinkTokenOf(fragment)).toBe(token);
  });

  it('has the API path of a view and asks robots to stay away', () => {
    expect(publicViewPath(TOKEN)).toBe(`/public/${TOKEN}`);
    expect(PUBLIC_ROBOTS).toContain('noindex');
    expect(PUBLIC_ROBOTS).toContain('nofollow');
  });
});

describe('creating public links', () => {
  it.each([
    ['whole workbook, no expiry', { tableId: null, expiresAt: null }, true],
    ['one table, with expiry', { tableId: 't1', expiresAt: '2026-02-01T00:00:00.000Z' }, true],
    ['missing fields', {}, false],
    ['bad table id', { tableId: 't 1', expiresAt: null }, false],
    ['time with offset', { tableId: null, expiresAt: '2026-02-01T00:00:00+02:00' }, false],
    ['extra field', { tableId: null, expiresAt: null, token: TOKEN }, false],
  ])('CreatePublicLinkRequest: %s', (_case, body, valid) => {
    expect(CreatePublicLinkRequest.safeParse(body).success).toBe(valid);
  });

  it.each([
    ['now', NOW, 'past'],
    ['in the past', NOW - DAY, 'past'],
    ['in one minute', NOW + 60_000, null],
    ['at the latest allowed day', NOW + maxPublicLinkExpiryDays * DAY, null],
    ['after it', NOW + maxPublicLinkExpiryDays * DAY + 1000, 'tooLate'],
  ])('expiry %s', (_case, at, problem) => {
    expect(publicLinkExpiryProblem(new Date(at).toISOString(), NOW)).toBe(problem);
  });

  it('carries the link only in the create answer', () => {
    expect(PublicLinkList.safeParse({ links: [summary] }).success).toBe(true);
    expect(PublicLinkList.safeParse({ links: [{ ...summary, token: TOKEN }] }).success).toBe(false);
    expect(
      CreatedPublicLink.safeParse({ link: summary, url: `https://app.example.com/view#${TOKEN}` })
        .success,
    ).toBe(true);
    expect(
      CreatedPublicLink.safeParse({ link: summary, url: `javascript:alert(1)#${TOKEN}` }).success,
    ).toBe(false);
  });

  it.each([['active'], ['expired'], ['disabled']])('knows the status %s', (status) => {
    expect(PublicLinkList.safeParse({ links: [{ ...summary, status }] }).success).toBe(true);
  });
});

describe('public views', () => {
  it('accepts values, styles and layout', () => {
    expect(PublicView.safeParse({ name: 'Shop', tables: [table] }).success).toBe(true);
  });

  it.each([
    ['a schema', { schema: { nodes: [], edges: [], outputNodeId: 'n1' } }],
    ['cell settings', { settings: { paused: true } }],
    ['errors', { errors: ['Timeout'] }],
  ])('refuses a cell with %s', (_case, extra) => {
    const cell = { ...table.cells[0], ...extra };
    expect(
      PublicView.safeParse({ name: 'Shop', tables: [{ ...table, cells: [cell] }] }).success,
    ).toBe(false);
  });

  it('refuses anything besides the name and tables', () => {
    expect(PublicView.safeParse({ name: 'Shop', tables: [], workspaceId: 'ws1' }).success).toBe(
      false,
    );
    expect(
      PublicView.safeParse({ name: 'Shop', tables: [{ ...table, owner: 'u1' }] }).success,
    ).toBe(false);
  });
});

describe('abuse reports', () => {
  it.each([
    ['reason only', { reason: 'scam', details: '' }, true],
    ['with details', { reason: 'other', details: 'Fake prices' }, true],
    ['longest details', { reason: 'spam', details: 'x'.repeat(maxAbuseReportDetailsLength) }, true],
    [
      'details too long',
      { reason: 'spam', details: 'x'.repeat(maxAbuseReportDetailsLength + 1) },
      false,
    ],
    ['unknown reason', { reason: 'boring', details: '' }, false],
    ['no details field', { reason: 'scam' }, false],
  ])('AbuseReportRequest: %s', (_case, body, valid) => {
    expect(AbuseReportRequest.safeParse(body).success).toBe(valid);
  });

  it('trims the details', () => {
    expect(AbuseReportRequest.parse({ reason: 'illegal', details: '  x  ' }).details).toBe('x');
  });

  it('answers a report without counts', () => {
    expect(AbuseReportReceipt.safeParse({ received: true }).success).toBe(true);
    expect(AbuseReportReceipt.safeParse({ received: true, reports: 3 }).success).toBe(false);
  });
});
