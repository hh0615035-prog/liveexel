import {
  AbuseReportReceipt,
  CSRF_TOKEN_HEADER,
  CreatedPublicLink,
  CreatedWorkbook,
  PUBLIC_ROBOTS,
  PublicLinkList,
  PublicView,
  RevokedPublicLink,
  abuseReportsToDisableLink,
  maxPublicLinkExpiryDays,
  maxPublicLinksPerWorkbook,
  publicLinkTokenOf,
  publicViewPath,
  successEnvelope,
} from '@livetables/contracts';
import { SEED_WORKBOOK } from '@livetables/server-core';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { devUserId } from '../auth/identity.js';
import { devSignIn, errorOf, jsonMutation } from '../testing/session-client.js';
import { APP_URL, testApp, type TestAppOptions } from '../testing/test-app.js';

const Created = successEnvelope(CreatedPublicLink);
const List = successEnvelope(PublicLinkList);
const Revoked = successEnvelope(RevokedPublicLink);
const View = successEnvelope(PublicView);
const Receipt = successEnvelope(AbuseReportReceipt);
const NewWorkbook = successEnvelope(CreatedWorkbook);
const DAY = 86_400_000;

/** Alice (admin) with Mia (member) and Vic (viewer) in her workspace, and her workbook; Bob has his own. */
const team = async (options: TestAppOptions = {}) => {
  const logLines: string[] = [];
  const ctx = testApp({ logLines, ...options });
  const alice = await devSignIn(ctx.app, 'alice@example.com', 'Alice');
  const ws = alice.info.workspace.id;
  ctx.memory.addMember(ws, devUserId('mia@example.com'), 'member');
  ctx.memory.addMember(ws, devUserId('vic@example.com'), 'viewer');
  const mia = await devSignIn(ctx.app, 'mia@example.com', 'Mia');
  const vic = await devSignIn(ctx.app, 'vic@example.com', 'Vic');
  const bob = await devSignIn(ctx.app, 'bob@example.com', 'Bob');
  const res = await alice.request(
    '/workbooks',
    jsonMutation('POST', SEED_WORKBOOK, 'wb-create-00000001'),
  );
  if (res.status !== 200) throw new Error(`workbook create failed with ${String(res.status)}`);
  const workbookId = NewWorkbook.parse(await res.json()).data.id;
  const linksPath = `/workbooks/${workbookId}/public-links`;
  return { ...ctx, logLines, alice, mia, vic, bob, ws, workbookId, linksPath };
};
type Team = Awaited<ReturnType<typeof team>>;
type Who = 'alice' | 'mia' | 'vic' | 'bob';

let keys = 0;
const nextKey = () => `link-key-${String((keys += 1)).padStart(8, '0')}`;

const createLink = (
  ctx: Team,
  body: unknown = { tableId: null, expiresAt: null },
  who: Who = 'alice',
  key = nextKey(),
) => ctx[who].request(ctx.linksPath, jsonMutation('POST', body, key));

const created = async (ctx: Team, body?: unknown) => {
  const res = await createLink(ctx, body);
  expect(res.status).toBe(200);
  const data = Created.parse(await res.json()).data;
  const token = publicLinkTokenOf(new URL(data.url).hash);
  if (token === null) throw new Error('no token in the link');
  return { ...data, token };
};

/** A visitor's request: no cookie, from `ip`. */
const visit = (ctx: Team, token: string, ip = '203.0.113.1') =>
  ctx.app.request(publicViewPath(token), { headers: { 'x-test-client-ip': ip } });

/** A visitor's report the way the web app sends it: no cookie, a CSRF header without session. */
const report = (
  ctx: Team,
  token: string,
  ip = '203.0.113.1',
  body: unknown = { reason: 'scam', details: 'Fake prices' },
  headers: Record<string, string> = {},
) =>
  ctx.app.request(`${publicViewPath(token)}/reports`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': nextKey(),
      [CSRF_TOKEN_HEADER]: 'none',
      'x-test-client-ip': ip,
      ...headers,
    },
    body: JSON.stringify(body),
  });

describe('POST /workbooks/:id/public-links', () => {
  it('makes a link with the token in its fragment, shown once; only its SHA-256 is stored', async () => {
    const ctx = await team();
    const res = await createLink(ctx);
    expect(res.status).toBe(200);
    const text = await res.text();
    const data = Created.parse(JSON.parse(text)).data;
    expect(data.link).toMatchObject({
      workbookId: ctx.workbookId,
      tableId: null,
      expiresAt: null,
      status: 'active',
      reports: 0,
    });
    const url = new URL(data.url);
    expect(`${url.origin}${url.pathname}`).toBe(`${APP_URL}/view`);
    const token = publicLinkTokenOf(url.hash);
    expect(token).not.toBeNull();
    const [stored] = ctx.publicLinks.links;
    expect(stored?.tokenHash).toBe(
      createHash('sha256')
        .update(token ?? '')
        .digest('hex'),
    );
    expect(JSON.stringify(ctx.publicLinks.links)).not.toContain(token);
    // The security log has the link, never its token.
    const logged = ctx.memory.events.find((e) => e.event === 'public_link.created');
    expect(logged?.detail).toMatchObject({ link: data.link.id, workbook: ctx.workbookId });
    expect(JSON.stringify(ctx.memory.events)).not.toContain(token);
    expect(ctx.logLines.join('\n')).not.toContain(token);
  });

  it('makes a link to one table with an expiry', async () => {
    const ctx = await team();
    const expiresAt = new Date(ctx.clock.ms + 7 * DAY).toISOString();
    const link = await created(ctx, { tableId: 'order', expiresAt });
    expect(link.link).toMatchObject({ tableId: 'order', expiresAt });
  });

  it.each([
    ['a member', 'mia', 403, 'errors.auth.forbidden'],
    ['a viewer', 'vic', 403, 'errors.auth.forbidden'],
    ['another workspace (IDOR)', 'bob', 404, 'errors.publicLink.targetNotFound'],
  ] as const)('refuses %s', async (_case, who, status, message) => {
    const ctx = await team();
    const res = await createLink(ctx, undefined, who);
    expect(res.status).toBe(status);
    expect((await errorOf(res)).message).toBe(message);
    expect(ctx.publicLinks.links).toEqual([]);
  });

  it.each([
    ['a null body', null, 'errors.publicLink.invalid'],
    ['a bad table id', { tableId: 'a b', expiresAt: null }, 'errors.publicLink.invalid'],
    [
      'an expiry in the past',
      { tableId: null, expiresAt: '2025-01-01T00:00:00Z' },
      'errors.publicLink.expiryPast',
    ],
  ])('refuses %s', async (_case, body, message) => {
    const ctx = await team();
    const res = await createLink(ctx, body);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe(message);
  });

  it('refuses an expiry past maxPublicLinkExpiryDays, a missing table and a missing key', async () => {
    const ctx = await team();
    const late = new Date(ctx.clock.ms + (maxPublicLinkExpiryDays + 1) * DAY).toISOString();
    const tooLate = await createLink(ctx, { tableId: null, expiresAt: late });
    expect((await errorOf(tooLate)).message).toBe('errors.publicLink.expiryTooLate');
    const missing = await createLink(ctx, { tableId: 'no-such-table', expiresAt: null });
    expect(missing.status).toBe(404);
    const noKey = await ctx.alice.request(ctx.linksPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tableId: null, expiresAt: null }),
    });
    expect((await errorOf(noKey)).message).toBe('errors.idempotencyKey.required');
    expect(ctx.publicLinks.links).toEqual([]);
  });

  it('cannot show the link again on a retry, and stops at maxPublicLinksPerWorkbook', async () => {
    const ctx = await team();
    const key = nextKey();
    expect((await createLink(ctx, undefined, 'alice', key)).status).toBe(200);
    const retry = await createLink(ctx, undefined, 'alice', key);
    expect(retry.status).toBe(409);
    expect((await errorOf(retry)).message).toBe('errors.publicLink.shownOnce');
    for (let n = 1; n < maxPublicLinksPerWorkbook; n += 1) await created(ctx);
    const over = await createLink(ctx);
    expect(over.status).toBe(409);
    expect((await errorOf(over)).message).toBe('errors.publicLink.tooMany');
  });
});

describe('GET /workbooks/:id/public-links and revoking', () => {
  it('lists the links to every member, never their tokens; other workspaces see none', async () => {
    const ctx = await team();
    const link = await created(ctx);
    for (const who of ['alice', 'mia', 'vic'] as const) {
      const res = await ctx[who].request(ctx.linksPath);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(List.parse(JSON.parse(text)).data.links.map((l) => l.id)).toEqual([link.link.id]);
      expect(text).not.toContain(link.token);
    }
    const bob = await ctx.bob.request(ctx.linksPath);
    expect(List.parse(await bob.json()).data.links).toEqual([]);
  });

  it('lets admins revoke a link; the link then answers 404', async () => {
    const ctx = await team();
    const link = await created(ctx);
    const path = `${ctx.linksPath}/${link.link.id}`;
    for (const who of ['mia', 'vic'] as const) {
      expect(
        (await ctx[who].request(path, jsonMutation('DELETE', undefined, nextKey()))).status,
      ).toBe(403);
    }
    const bob = await ctx.bob.request(path, jsonMutation('DELETE', undefined, nextKey()));
    expect(bob.status).toBe(404);
    expect((await visit(ctx, link.token)).status).toBe(200);

    const res = await ctx.alice.request(path, jsonMutation('DELETE', undefined, nextKey()));
    expect(Revoked.parse(await res.json()).data).toEqual({ id: link.link.id, revoked: true });
    expect(ctx.memory.events.some((e) => e.event === 'public_link.revoked')).toBe(true);
    const gone = await visit(ctx, link.token);
    expect(gone.status).toBe(404);
    expect((await errorOf(gone)).message).toBe('errors.publicLink.notFound');
    const list = await ctx.alice.request(ctx.linksPath);
    expect(List.parse(await list.json()).data.links).toEqual([]);
  });
});

describe('GET /public/:token', () => {
  it('shows values and styles to anyone, with noindex and no caching, and no member data', async () => {
    const ctx = await team();
    const link = await created(ctx);
    const res = await visit(ctx, link.token);
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBe(PUBLIC_ROBOTS);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const text = await res.text();
    const view = View.parse(JSON.parse(text)).data;
    expect(view.name).toBe(SEED_WORKBOOK.name);
    expect(view.tables.map((t) => t.id)).toEqual(SEED_WORKBOOK.tables.map((t) => t.id));
    for (const hidden of ['schema', 'settings', 'nodes', 'Alice', 'alice@', ctx.ws, 'revision']) {
      expect(text).not.toContain(hidden);
    }
  });

  it('shows one table of a table link', async () => {
    const ctx = await team();
    const link = await created(ctx, { tableId: 'order', expiresAt: null });
    const view = View.parse(await (await visit(ctx, link.token)).json()).data;
    expect(view.tables.map((t) => t.id)).toEqual(['order']);
  });

  it('answers 404 for unknown, malformed and expired links, with noindex too', async () => {
    const ctx = await team();
    const link = await created(ctx, {
      tableId: null,
      expiresAt: new Date(ctx.clock.ms + DAY).toISOString(),
    });
    expect((await visit(ctx, link.token)).status).toBe(200);
    for (const token of ['x'.repeat(43), 'short', `${'y'.repeat(43)}%2F..`]) {
      const res = await visit(ctx, token);
      expect(res.status).toBe(404);
      expect(res.headers.get('X-Robots-Tag')).toBe(PUBLIC_ROBOTS);
    }
    ctx.clock.ms += DAY;
    const expired = await visit(ctx, link.token);
    expect(expired.status).toBe(404);
    expect((await errorOf(expired)).message).toBe('errors.publicLink.notFound');
    const list = await ctx.alice.request(ctx.linksPath);
    expect(List.parse(await list.json()).data.links[0]?.status).toBe('expired');
  });

  it('computes a workbook version once for many visitors', async () => {
    const ctx = await team();
    const link = await created(ctx);
    const other = await created(ctx);
    for (let n = 0; n < 3; n += 1) expect((await visit(ctx, link.token)).status).toBe(200);
    expect((await visit(ctx, other.token)).status).toBe(200);
    expect(ctx.publicLinks.loads()).toBe(1);
  });

  it('limits requests per link and per IP', async () => {
    const perLink = await team({ publicLinkLimit: 2 });
    const link = await created(perLink);
    expect((await visit(perLink, link.token, '203.0.113.1')).status).toBe(200);
    expect((await visit(perLink, link.token, '203.0.113.2')).status).toBe(200);
    const limited = await visit(perLink, link.token, '203.0.113.3');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).not.toBeNull();
    expect(limited.headers.get('X-Robots-Tag')).toBe(PUBLIC_ROBOTS);

    const perIp = await team({ publicIpLimit: 2 });
    const first = await created(perIp);
    const second = await created(perIp);
    expect((await visit(perIp, first.token)).status).toBe(200);
    expect((await visit(perIp, second.token)).status).toBe(200);
    expect((await visit(perIp, first.token)).status).toBe(429);
    expect((await visit(perIp, first.token, '198.51.100.9')).status).toBe(200);
  });
});

describe('POST /public/:token/reports', () => {
  it('stores one report per visitor and disables the link after abuseReportsToDisableLink', async () => {
    const ctx = await team();
    const link = await created(ctx);
    for (let n = 1; n < abuseReportsToDisableLink; n += 1) {
      const res = await report(ctx, link.token, `203.0.113.${String(n)}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Robots-Tag')).toBe(PUBLIC_ROBOTS);
      expect(Receipt.parse(await res.json()).data).toEqual({ received: true });
      // The same visitor again counts once.
      expect((await report(ctx, link.token, `203.0.113.${String(n)}`)).status).toBe(200);
    }
    expect(ctx.publicLinks.reports).toHaveLength(abuseReportsToDisableLink - 1);
    expect((await visit(ctx, link.token)).status).toBe(200);

    expect((await report(ctx, link.token, '198.51.100.1')).status).toBe(200);
    expect((await visit(ctx, link.token)).status).toBe(404);
    expect((await report(ctx, link.token, '198.51.100.2')).status).toBe(404);
    const list = await ctx.alice.request(ctx.linksPath);
    expect(List.parse(await list.json()).data.links[0]).toMatchObject({
      status: 'disabled',
      reports: abuseReportsToDisableLink,
    });
    // The IP address itself is never stored.
    expect(JSON.stringify(ctx.publicLinks.reports)).not.toContain('203.0.113');
  });

  it.each([
    ['an unknown reason', { reason: 'boring', details: '' }],
    ['no details field', { reason: 'scam' }],
    ['details too long', { reason: 'scam', details: 'x'.repeat(1001) }],
  ])('refuses %s', async (_case, body) => {
    const ctx = await team();
    const link = await created(ctx);
    const res = await report(ctx, link.token, '203.0.113.1', body);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe('errors.publicLink.reportInvalid');
    expect(ctx.publicLinks.reports).toEqual([]);
  });

  it('needs an Idempotency-Key and a same-site request', async () => {
    const ctx = await team();
    const link = await created(ctx);
    const noKey = await ctx.app.request(`${publicViewPath(link.token)}/reports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CSRF_TOKEN_HEADER]: 'none' },
      body: JSON.stringify({ reason: 'scam', details: '' }),
    });
    expect((await errorOf(noKey)).message).toBe('errors.idempotencyKey.required');
    const crossSite = await report(ctx, link.token, '203.0.113.1', undefined, {
      'Sec-Fetch-Site': 'cross-site',
    });
    expect(crossSite.status).toBe(403);
    expect(ctx.publicLinks.reports).toEqual([]);
  });

  it('answers 404 for an unknown link', async () => {
    const ctx = await team();
    expect((await report(ctx, 'z'.repeat(43))).status).toBe(404);
  });
});
