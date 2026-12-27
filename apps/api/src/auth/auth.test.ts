import { RequestId, SessionInfo, successEnvelope } from '@livetables/contracts';
import { createLogger } from '@livetables/logger';
import { Actor as SessionActor } from '@livetables/server-core';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { AppEnv } from '../app-env.js';
import { createApp } from '../app.js';
import { createInMemoryRateLimiter } from '../rate-limit/rate-limiter.js';
import { IDP_ISSUER } from '../testing/fake-idp.js';
import { createTestProxy } from '../testing/fake-proxy.js';
import { createMemoryAiStore } from '../testing/memory-ai-store.js';
import { createMemorySecretStore } from '../testing/memory-secret-store.js';
import { createMemoryNotificationStore } from '../testing/memory-notification-store.js';
import { createMemoryPublicLinkStore } from '../testing/memory-public-link-store.js';
import { createMemoryWebhookStore } from '../testing/memory-webhook-store.js';
import { createMemoryWorkbookStore } from '../testing/memory-workbook-store.js';
import {
  ANONYMOUS_CSRF,
  devLoginRequest,
  devSignIn,
  errorOf,
  sessionFor,
} from '../testing/session-client.js';
import {
  APP_URL,
  setCookieHeader,
  setCookieValue,
  testApp,
  testAuth,
} from '../testing/test-app.js';
import { testObservability } from '../testing/test-observability.js';
import { hashSessionToken, deriveAuthKeys, randomToken } from './crypto.js';
import { assertEveryRouteGuarded, createGuards, isAccessGuard } from './guards.js';
import { devUserId, oidcUserId } from './identity.js';

const SessionEnvelope = successEnvelope(SessionInfo);
const DAY_MS = 24 * 60 * 60 * 1000;

/** Starts single sign-on; returns the login cookie and what the provider redirects back with. */
const startSso = async (ctx: ReturnType<typeof testApp>) => {
  const res = await ctx.app.request('/auth/login');
  expect(res.status).toBe(302);
  const loginCookie = setCookieValue(res, 'lt_login') ?? '';
  const { code, state } = ctx.idp.authorize(res.headers.get('Location') ?? '');
  return { res, loginCookie, code, state };
};

const callback = (
  ctx: ReturnType<typeof testApp>,
  query: string,
  loginCookie?: string,
  extraCookie = '',
) =>
  ctx.app.request(`/auth/callback?${query}`, {
    headers:
      loginCookie === undefined
        ? {}
        : { Cookie: [`__Host-lt_login=${loginCookie}`, extraCookie].filter(Boolean).join('; ') },
  });

const params = (values: Record<string, string>) => new URLSearchParams(values).toString();

describe('access guards', () => {
  it('starts every route of the API with requireRole or allowAnonymous', () => {
    const { app } = testApp();
    const routes = app.routes.filter((r) => !(r.method === 'ALL' && r.path === '/*'));
    expect(routes.length).toBeGreaterThan(10);
    const first = new Map<string, unknown>();
    for (const route of routes) {
      const key = `${route.method} ${route.path}`;
      if (!first.has(key)) first.set(key, route.handler);
    }
    expect([...first.keys()].sort()).toEqual([
      'DELETE /secrets/:id',
      'DELETE /workbooks/:id',
      'DELETE /workbooks/:id/cells/:cellId/webhooks/:webhookId',
      'DELETE /workbooks/:id/public-links/:linkId',
      'DELETE /workbooks/:id/tables/:tableId/cells/:cellId/ai/chat',
      'GET /ai/usage',
      'GET /auth/callback',
      'GET /auth/login',
      'GET /auth/session',
      'GET /health',
      'GET /invitations',
      'GET /members',
      'GET /metrics',
      'GET /notifications',
      'GET /notifications/email',
      'GET /public/:token',
      'GET /secrets',
      'GET /status',
      'GET /workbooks',
      'GET /workbooks/:id',
      'GET /workbooks/:id/cells/:cellId/webhooks',
      'GET /workbooks/:id/draft',
      'GET /workbooks/:id/drafts',
      'GET /workbooks/:id/drafts/:branchId',
      'GET /workbooks/:id/history',
      'GET /workbooks/:id/public-links',
      'GET /workbooks/:id/snapshots',
      'GET /workbooks/:id/tables/:tableId/cells/:cellId/ai/chat',
      'GET /workbooks/:id/tables/:tableId/cells/:cellId/history',
      'GET /workbooks/:id/values',
      'POST /auth/dev-login',
      'POST /auth/logout',
      'POST /client-errors',
      'POST /email/unsubscribe/:token',
      'POST /hooks/:token',
      'POST /invitations',
      'POST /invitations/:id/revoke',
      'POST /invitations/accept',
      'POST /members/:userId/block',
      'POST /members/:userId/unblock',
      'POST /notifications/:id/read',
      'POST /notifications/read-all',
      'POST /proxy/test',
      'POST /public/:token/reports',
      'POST /secrets',
      'POST /workbooks',
      'POST /workbooks/:id/ai/explain',
      'POST /workbooks/:id/ai/schema',
      'POST /workbooks/:id/cells/:cellId/webhooks',
      'POST /workbooks/:id/draft/submit',
      'POST /workbooks/:id/drafts/:branchId/approve',
      'POST /workbooks/:id/drafts/:branchId/reject',
      'POST /workbooks/:id/operations',
      'POST /workbooks/:id/public-links',
      'POST /workbooks/:id/rollback',
      'POST /workbooks/:id/snapshots',
      'POST /workbooks/:id/tables/:tableId/cells/:cellId/ai/debug',
      'PUT /ai/settings',
      'PUT /members/:userId/role',
      'PUT /notifications/email',
      'PUT /secrets/:id',
    ]);
    for (const handler of first.values()) expect(isAccessGuard(handler)).toBe(true);
  });

  it('refuses to build an app with an unguarded route', () => {
    const guards = createGuards({
      store: testAuth().memory.store,
      keys: deriveAuthKeys('k'.repeat(40)),
    });
    const app = new Hono<AppEnv>();
    app.use(async (_c, next) => {
      await next();
    });
    app.get('/ok', guards.allowAnonymous(), (c) => c.text('ok'));
    app.get('/private', guards.requireRole(['admin']), (c) => c.text('ok'));
    expect(() => {
      assertEveryRouteGuarded(app);
    }).not.toThrow();
    app.post('/forgotten', (c) => c.text('oops'));
    expect(() => {
      assertEveryRouteGuarded(app);
    }).toThrow('POST /forgotten');
    // A guard that is not the first handler does not count.
    const late = new Hono<AppEnv>();
    late.get(
      '/late',
      async (_c, next) => next(),
      guards.allowAnonymous(),
      (c) => c.text('x'),
    );
    expect(() => {
      assertEveryRouteGuarded(late);
    }).toThrow('GET /late');
  });

  it('requireRole refuses a role that is not listed before the handler runs', async () => {
    const keys = deriveAuthKeys('k'.repeat(40));
    const token = randomToken();
    const actor = { userId: 'u1', workspaceId: 'w1', role: 'member' } as const;
    const guards = createGuards({
      store: {
        findSession: (hash) =>
          Promise.resolve(
            hash === hashSessionToken(keys, token)
              ? { status: 'active', actor: SessionActor.parse(actor) }
              : null,
          ),
      },
      keys,
    });
    let reached = 0;
    const app = new Hono<AppEnv>();
    app.use(async (c, next) => {
      c.set('requestId', RequestId.parse('req1'));
      await next();
    });
    for (const [path, roles] of [
      ['/admin', ['admin']],
      ['/writer', ['admin', 'member']],
    ] as const) {
      app.get(path, guards.requireRole(roles), (c) => {
        reached += 1;
        return c.json(c.get('actor'));
      });
    }
    const headers = { Cookie: `__Host-lt_session=${token}` };
    const denied = await app.request('/admin', { headers });
    expect(denied.status).toBe(403);
    expect(await errorOf(denied)).toMatchObject({ message: 'errors.auth.forbidden' });
    expect(reached).toBe(0);
    const allowed = await app.request('/writer', { headers });
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual(actor);
    expect(reached).toBe(1);
  });

  it('does not take an ordinary middleware for a guard', () => {
    expect(isAccessGuard(async (_c: unknown, next: () => Promise<void>) => next())).toBe(false);
    expect(isAccessGuard(undefined)).toBe(false);
  });

  it.each([
    ['GET', '/auth/session'],
    ['POST', '/auth/logout'],
    ['GET', '/members'],
    ['PUT', '/members/someone/role'],
    ['POST', '/members/someone/block'],
    ['POST', '/members/someone/unblock'],
    ['GET', '/secrets'],
    ['POST', '/secrets'],
    ['PUT', '/secrets/someone'],
    ['DELETE', '/secrets/someone'],
    ['POST', '/proxy/test'],
    ['GET', '/workbooks/some-id/values?since=0'],
    ['GET', '/workbooks/some-id/cells/some-cell/webhooks'],
    ['POST', '/workbooks/some-id/cells/some-cell/webhooks'],
    ['DELETE', '/workbooks/some-id/cells/some-cell/webhooks/wh_1'],
    ['GET', '/notifications'],
    ['POST', '/notifications/n-1/read'],
    ['POST', '/notifications/read-all'],
    ['GET', '/notifications/email'],
    ['PUT', '/notifications/email'],
    ['GET', '/invitations'],
    ['POST', '/invitations'],
    ['POST', '/invitations/inv-1/revoke'],
    ['POST', '/invitations/accept'],
    ['GET', '/workbooks/some-id/public-links'],
    ['POST', '/workbooks/some-id/public-links'],
    ['DELETE', '/workbooks/some-id/public-links/pl_1'],
    ['GET', '/ai/usage'],
    ['PUT', '/ai/settings'],
    ['POST', '/workbooks/some-id/ai/explain'],
    ['POST', '/workbooks/some-id/ai/schema'],
    ['POST', '/workbooks/some-id/tables/t/cells/c/ai/debug'],
    ['GET', '/workbooks/some-id/tables/t/cells/c/ai/chat'],
    ['DELETE', '/workbooks/some-id/tables/t/cells/c/ai/chat'],
  ])('answers %s %s without a session with 401', async (method, path) => {
    const { app } = testApp();
    const res = await app.request(path, { method, headers: { 'X-CSRF-Token': ANONYMOUS_CSRF } });
    expect(res.status).toBe(401);
    expect(await errorOf(res)).toMatchObject({
      code: 'UNAUTHENTICATED',
      message: 'errors.auth.required',
    });
  });

  it('refuses a SESSION_SECRET shorter than the minimum', () => {
    const { auth } = testAuth();
    const limiter = createInMemoryRateLimiter({ limit: 1, windowMs: 1, maxKeys: 1, now: () => 0 });
    expect(() =>
      createApp({
        allowedOrigins: [],
        generateId: () => 'x',
        rateLimit: {
          byIp: limiter,
          byUser: limiter,
          clientIp: () => undefined,
          userId: () => undefined,
          now: () => 0,
        },
        logger: createLogger({ name: 'api', level: 'silent' }),
        auth: { ...auth, sessionSecret: 'k'.repeat(31) },
        workbooks: { store: createMemoryWorkbookStore(() => 0).store, now: () => 0 },
        secrets: { store: createMemorySecretStore(() => 0, auth.store).store },
        proxy: { proxy: createTestProxy().proxy },
        webhooks: {
          enabled: true,
          store: createMemoryWebhookStore(
            () => 0,
            () => undefined,
          ).store,
          limiter,
        },
        notifications: { store: createMemoryNotificationStore(() => 0).store },
        publicLinks: {
          store: createMemoryPublicLinkStore(
            () => 0,
            () => undefined,
          ).store,
          byLink: limiter,
          byIp: limiter,
        },
        ai: { gateway: null, store: createMemoryAiStore().store },
        observability: testObservability({ logger: createLogger({ name: 'api', level: 'silent' }) })
          .deps,
      }),
    ).toThrow(RangeError);
  });
});

describe('single sign-on', () => {
  it('starts with a redirect to the provider and a signed, short-lived login cookie', async () => {
    const ctx = testApp();
    const { res } = await startSso(ctx);
    const location = new URL(res.headers.get('Location') ?? '');
    expect(location.origin).toBe(IDP_ISSUER);
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    const cookie = setCookieHeader(res, 'lt_login') ?? '';
    for (const attribute of ['Max-Age=600', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']) {
      expect(cookie).toContain(attribute);
    }
    expect(cookie).not.toContain('Domain');
    // The PKCE verifier stays on the server side of the cookie signature, never in the URL.
    expect(location.searchParams.get('code_challenge')).not.toBe(
      location.searchParams.get('state'),
    );
  });

  it('signs a new user in: user, personal workspace as admin, session cookie, security log', async () => {
    const ctx = testApp();
    const { loginCookie, code, state } = await startSso(ctx);
    const res = await callback(ctx, params({ code, state }), loginCookie);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(APP_URL);
    const session = setCookieHeader(res, 'lt_session') ?? '';
    for (const attribute of ['Max-Age=604800', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']) {
      expect(session).toContain(attribute);
    }
    expect(setCookieHeader(res, 'lt_login')).toContain('Max-Age=0');

    const token = setCookieValue(res, 'lt_session') ?? '';
    const me = await sessionFor(ctx.app, token)('/auth/session');
    expect(me.status).toBe(200);
    expect(me.headers.get('Cache-Control')).toBe('no-store');
    const info = SessionEnvelope.parse(await me.json()).data;
    const userId = oidcUserId(IDP_ISSUER, 'subject-1');
    expect(info).toMatchObject({
      user: { id: userId, email: 'ada@example.com', displayName: 'Ada Lovelace' },
      workspace: { name: 'Ada Lovelace' },
      role: 'admin',
    });
    expect(ctx.memory.events).toEqual([
      {
        event: 'auth.login',
        userId,
        workspaceId: info.workspace.id,
        detail: { method: 'oidc', firstLogin: true },
      },
    ]);
    // The provider said email_verified: notification emails may go to this address.
    expect([...ctx.memory.confirmedEmails]).toEqual([userId]);
  });

  it('signs a returning user into the same account and workspace', async () => {
    const ctx = testApp();
    const first = await startSso(ctx);
    await callback(ctx, params({ code: first.code, state: first.state }), first.loginCookie);
    const second = await startSso(ctx);
    const res = await callback(
      ctx,
      params({ code: second.code, state: second.state }),
      second.loginCookie,
    );
    expect(res.status).toBe(302);
    expect(ctx.memory.events.map((e) => e.detail['firstLogin'])).toEqual([true, false]);
    expect(new Set(ctx.memory.events.map((e) => e.workspaceId)).size).toBe(1);
  });

  it('ends a session the browser already had (no session fixation)', async () => {
    const ctx = testApp();
    const old = await devSignIn(ctx.app, 'ada@example.org');
    const { loginCookie, code, state } = await startSso(ctx);
    const res = await callback(ctx, params({ code, state }), loginCookie, old.cookie);
    expect(res.status).toBe(302);
    expect(setCookieValue(res, 'lt_session')).not.toBe(old.token);
    expect((await old.request('/auth/session')).status).toBe(401);
  });

  it.each<[string, (s: Sso) => { query: string; cookie?: string }]>([
    ['without the login cookie', (s: Sso) => ({ query: params({ code: s.code, state: s.state }) })],
    [
      'with another state',
      (s: Sso) => ({
        query: params({ code: s.code, state: randomToken() }),
        cookie: s.loginCookie,
      }),
    ],
    ['without a code', (s: Sso) => ({ query: params({ state: s.state }), cookie: s.loginCookie })],
    [
      'with a tampered login cookie',
      (s: Sso) => ({
        query: params({ code: s.code, state: s.state }),
        cookie: `x${s.loginCookie}`,
      }),
    ],
    [
      'with an error from the provider',
      (s: Sso) => ({
        query: params({
          error: 'access_denied',
          error_description: '<script>x</script>',
          state: s.state,
        }),
        cookie: s.loginCookie,
      }),
    ],
  ])('refuses the callback %s', async (_case, make) => {
    const ctx = testApp();
    const sso = await startSso(ctx);
    const { query, cookie } = make(sso);
    const res = await callback(ctx, query, cookie);
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toContain('script');
    expect(JSON.parse(text)).toMatchObject({ error: { message: 'errors.auth.loginFailed' } });
    expect(setCookieValue(res, 'lt_session')).toBeUndefined();
    expect(ctx.memory.events).toEqual([]);
  });

  it('refuses a sign-in that took longer than the login cookie lifetime', async () => {
    const ctx = testApp();
    const { loginCookie, code, state } = await startSso(ctx);
    ctx.clock.ms += 601 * 1000;
    const res = await callback(ctx, params({ code, state }), loginCookie);
    expect(res.status).toBe(400);
  });

  it('refuses an ID token the provider issued to another client', async () => {
    const ctx = testApp();
    ctx.idp.settings.claims = { aud: 'another-client' };
    const { loginCookie, code, state } = await startSso(ctx);
    const res = await callback(ctx, params({ code, state }), loginCookie);
    expect(res.status).toBe(400);
    expect(setCookieValue(res, 'lt_session')).toBeUndefined();
  });

  it('answers 502 when the provider is down, logging no secrets', async () => {
    const logLines: string[] = [];
    const ctx = testApp({ logLines });
    ctx.idp.settings.failure = 503;
    const res = await ctx.app.request('/auth/login');
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toMatchObject({
      code: 'UPSTREAM_FAILED',
      message: 'errors.auth.providerUnavailable',
    });
    expect(setCookieValue(res, 'lt_login')).toBeUndefined();
    expect(logLines.join('')).toContain('single sign-on failed');
  });

  it('answers 404 when single sign-on is not configured (development only)', async () => {
    const ctx = testApp({ sso: false });
    for (const path of ['/auth/login', '/auth/callback?code=c&state=s']) {
      const res = await ctx.app.request(path);
      expect(res.status).toBe(404);
      expect((await errorOf(res)).message).toBe('errors.auth.ssoNotConfigured');
    }
  });
});

type Sso = Awaited<ReturnType<typeof startSso>>;

describe('development login', () => {
  it('signs in by email address and returns the session with its CSRF token', async () => {
    const ctx = testApp();
    const user = await devSignIn(ctx.app, 'Dev@Example.com', 'Dev');
    expect(user.info).toMatchObject({
      user: { id: devUserId('dev@example.com'), email: 'dev@example.com', displayName: 'Dev' },
      role: 'admin',
    });
    expect(user.info.csrfToken).not.toBe(user.token);
    expect(ctx.memory.events[0]).toMatchObject({
      event: 'auth.login',
      detail: { method: 'development', firstLogin: true },
    });
    // Nobody confirmed this address: it never gets notification emails.
    expect(ctx.memory.confirmedEmails.size).toBe(0);
  });

  it('does not exist unless NODE_ENV=development', async () => {
    const ctx = testApp({ devLogin: false });
    const res = await devLoginRequest(ctx.app, { email: 'dev@example.com' });
    expect(res.status).toBe(404);
    expect(setCookieValue(res, 'lt_session')).toBeUndefined();
  });

  it.each([
    ['an invalid email', { email: 'not-an-email' }],
    ['a missing email', {}],
    ['unknown fields', { email: 'dev@example.com', role: 'admin' }],
    ['a too long display name', { email: 'dev@example.com', displayName: 'x'.repeat(1000) }],
  ])('refuses %s', async (_case, body) => {
    const res = await devLoginRequest(testApp().app, body);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('VALIDATION');
  });

  it('accepts JSON only (no form posts from other sites)', async () => {
    const { app } = testApp();
    const res = await app.request('/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'X-CSRF-Token': ANONYMOUS_CSRF },
      body: JSON.stringify({ email: 'dev@example.com' }),
    });
    expect(res.status).toBe(400);
    const broken = await app.request('/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': ANONYMOUS_CSRF },
      body: '{"email":',
    });
    expect(broken.status).toBe(400);
  });

  it('refuses an email address that another account uses, without logging it', async () => {
    const logLines: string[] = [];
    const ctx = testApp({ logLines });
    const { loginCookie, code, state } = await startSso(ctx);
    await callback(ctx, params({ code, state }), loginCookie);
    const res = await devLoginRequest(ctx.app, { email: 'ada@example.com' });
    expect(res.status).toBe(409);
    expect((await errorOf(res)).message).toBe('errors.auth.emailTaken');
    expect(logLines.join('')).not.toContain('ada@example.com');
  });
});

describe('sessions', () => {
  it('refuses missing, malformed, unknown and expired sessions with 401', async () => {
    const ctx = testApp();
    const user = await devSignIn(ctx.app, 'dev@example.com');
    const unknown = await sessionFor(ctx.app, randomToken())('/auth/session');
    expect(unknown.status).toBe(401);
    // The useless cookie is removed.
    expect(setCookieHeader(unknown, 'lt_session')).toContain('Max-Age=0');
    expect((await sessionFor(ctx.app, 'not a token')('/auth/session')).status).toBe(401);
    expect((await user.request('/auth/session')).status).toBe(200);
    ctx.clock.ms += 7 * DAY_MS;
    expect((await user.request('/auth/session')).status).toBe(401);
  });

  it('stores only a hash of the session token, and never returns the token', async () => {
    const ctx = testApp();
    const user = await devSignIn(ctx.app, 'dev@example.com');
    expect([...ctx.memory.sessions.keys()]).toEqual([
      hashSessionToken(deriveAuthKeys('k'.repeat(48)), user.token),
    ]);
    const res = await user.request('/auth/session');
    expect(await res.text()).not.toContain(user.token);
  });

  it('logs out: ends the session, clears the cookie, writes security_log', async () => {
    const ctx = testApp();
    const user = await devSignIn(ctx.app, 'dev@example.com');
    const res = await user.request('/auth/logout', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(setCookieHeader(res, 'lt_session')).toContain('Max-Age=0');
    expect(ctx.memory.sessions.size).toBe(0);
    expect((await user.request('/auth/session')).status).toBe(401);
    expect(ctx.memory.events.map((e) => e.event)).toEqual(['auth.login', 'auth.logout']);
    expect(ctx.memory.events[1]?.workspaceId).toBe(user.info.workspace.id);
  });
});

describe('CSRF protection', () => {
  it('refuses a state-changing request without the session CSRF token', async () => {
    const ctx = testApp();
    const user = await devSignIn(ctx.app, 'dev@example.com');
    const other = await devSignIn(ctx.app, 'other@example.com');
    const send = sessionFor(ctx.app, user.token);
    for (const csrf of [undefined, '', 'guess', other.info.csrfToken, user.token]) {
      const res = await send('/auth/logout', {
        method: 'POST',
        headers: csrf === undefined ? {} : { 'X-CSRF-Token': csrf },
      });
      expect(res.status).toBe(403);
      expect(await errorOf(res)).toMatchObject({
        code: 'FORBIDDEN',
        message: 'errors.csrf.invalid',
      });
    }
    // Nothing happened: the session is still there.
    expect((await user.request('/auth/session')).status).toBe(200);
  });

  it('refuses cross-site requests even with the right token', async () => {
    const ctx = testApp();
    const user = await devSignIn(ctx.app, 'dev@example.com');
    const res = await user.request('/auth/logout', {
      method: 'POST',
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(res.status).toBe(403);
    const anonymous = await devLoginRequest(
      ctx.app,
      { email: 'x@example.com' },
      { 'Sec-Fetch-Site': 'cross-site' },
    );
    expect(anonymous.status).toBe(403);
  });

  it('needs the header for requests without a session too (login CSRF)', async () => {
    const { app } = testApp();
    const res = await app.request('/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'dev@example.com' }),
    });
    expect(res.status).toBe(403);
    expect(setCookieValue(res, 'lt_session')).toBeUndefined();
  });

  it('lets reads through without a token', async () => {
    const ctx = testApp();
    const user = await devSignIn(ctx.app, 'dev@example.com');
    const read = await sessionFor(ctx.app, user.token)('/auth/session');
    expect(read.status).toBe(200);
  });

  it('checks CSRF before the request reaches a handler', async () => {
    const ctx = testApp();
    const admin = await devSignIn(ctx.app, 'admin@example.com');
    const res = await sessionFor(ctx.app, admin.token)('/members/someone/block', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'test-key-0123456789' },
    });
    expect(res.status).toBe(403);
    expect(ctx.memory.events.map((e) => e.event)).toEqual(['auth.login']);
  });
});
