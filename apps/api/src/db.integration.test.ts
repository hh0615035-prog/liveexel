// Sign-in, sessions, roles and blocking through the whole API against a real PostgreSQL database
// (the server-core repositories, not the in-memory stand-in). Skipped unless TEST_DATABASE_URL is
// set. It applies pending migrations and adds rows with unique IDs; it never wipes anything (the
// server-core database tests, which do, run before this package's tests in `pnpm -r test`).
import { createLogger } from '@livetables/logger';
import { createDatabase, runMigrations, sql, type Database } from '@livetables/server-core';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { hashSessionToken, deriveAuthKeys } from './auth/crypto.js';
import { devUserId, oidcUserId } from './auth/identity.js';
import { createOidcClient } from './auth/oidc.js';
import { createPostgresAuthStore } from './auth/store.js';
import { createInMemoryRateLimiter } from './rate-limit/rate-limiter.js';
import {
  IDP_CLIENT_CREDENTIAL,
  IDP_CLIENT_ID,
  IDP_ISSUER,
  IDP_REDIRECT_URI,
  createFakeIdp,
} from './testing/fake-idp.js';
import { devLoginRequest, devSignIn, errorOf, jsonMutation } from './testing/session-client.js';
import { APP_URL, TEST_SESSION_KEY, setCookieValue } from './testing/test-app.js';

const url = process.env['TEST_DATABASE_URL'] ?? '';
const quietLog = { info: () => undefined, warn: () => undefined, error: () => undefined };
/** Keeps this run's rows apart from earlier runs and other tests. */
const run = randomUUID().slice(0, 8);
const email = (name: string) => `${name}-${run}@example.com`;

describe('in CI', () => {
  // GitHub Actions sets CI=true and starts a Postgres service: the tests below must not be skipped.
  it.runIf(process.env['CI'] === 'true')('has a test database', () => {
    expect(url).not.toBe('');
  });
});

describe.skipIf(url === '')('API with PostgreSQL', () => {
  let db: Database;
  const idp = createFakeIdp();
  /** Shared by every app below, so new workspace IDs never repeat. */
  let n = 0;
  const app = () => {
    const limiter = createInMemoryRateLimiter({
      limit: 10_000,
      windowMs: 60_000,
      maxKeys: 100,
      now: () => 0,
    });
    return createApp({
      allowedOrigins: [APP_URL],
      generateId: () => `${run}-${String((n += 1))}`,
      rateLimit: {
        byIp: limiter,
        byUser: limiter,
        clientIp: () => undefined,
        userId: () => undefined,
        now: () => 0,
      },
      logger: createLogger({ name: 'api', level: 'silent' }),
      auth: {
        store: createPostgresAuthStore(db),
        sessionSecret: TEST_SESSION_KEY,
        appUrl: APP_URL,
        oidc: createOidcClient(
          {
            issuer: IDP_ISSUER,
            clientId: IDP_CLIENT_ID,
            clientSecret: IDP_CLIENT_CREDENTIAL,
            redirectUri: IDP_REDIRECT_URI,
          },
          idp.fetch,
        ),
        devLogin: true,
        now: () => Date.now(),
      },
    });
  };
  const events = async (userId: string) =>
    db.query(sql`
      SELECT event, workspace_id, detail FROM security_log
      WHERE user_id = ${userId} OR detail ->> 'member' = ${userId}
      ORDER BY id`);

  beforeAll(async () => {
    const name = new URL(url).pathname.slice(1);
    if (!name.endsWith('_test')) {
      throw new Error('TEST_DATABASE_URL must name a database ending in "_test"');
    }
    db = createDatabase({ url });
    await runMigrations({ databaseUrl: url, log: quietLog });
  });

  afterAll(async () => {
    await db.close();
  });

  it('first login creates the user and a personal workspace; the session row holds a hash', async () => {
    const api = app();
    const ada = await devSignIn(api, email('ada'), 'Ada');
    expect(ada.info).toMatchObject({ role: 'admin', workspace: { name: 'Ada' } });
    const sessions = await db.query(
      sql`SELECT id FROM sessions WHERE user_id = ${ada.info.user.id}`,
    );
    expect(sessions).toEqual([
      { id: hashSessionToken(deriveAuthKeys(TEST_SESSION_KEY), ada.token) },
    ]);
    expect((await ada.request('/auth/session')).status).toBe(200);
    expect(await events(ada.info.user.id)).toEqual([
      {
        event: 'auth.login',
        workspace_id: ada.info.workspace.id,
        detail: { method: 'development', firstLogin: true },
      },
    ]);
  });

  it('signs in with single sign-on', async () => {
    const api = app();
    idp.settings.claims = { sub: `subject-${run}`, email: email('sso') };
    const start = await api.request('/auth/login');
    const loginCookie = setCookieValue(start, 'lt_login') ?? '';
    const { code, state } = idp.authorize(start.headers.get('Location') ?? '');
    const res = await api.request(
      `/auth/callback?${new URLSearchParams({ code, state }).toString()}`,
      {
        headers: { Cookie: `__Host-lt_login=${loginCookie}` },
      },
    );
    expect(res.status).toBe(302);
    const userId = oidcUserId(IDP_ISSUER, `subject-${run}`);
    expect(await db.query(sql`SELECT email FROM users WHERE id = ${userId}`)).toEqual([
      { email: email('sso') },
    ]);
  });

  it('role changes and blocks apply on the next request, and are logged', async () => {
    const api = app();
    const alice = await devSignIn(api, email('alice'), 'Alice');
    const ws = alice.info.workspace.id;
    // Mia exists and belongs to Alice's workspace only (there is no invitation flow yet).
    const miaId = devUserId(email('mia'));
    await db.query(sql`
      INSERT INTO users (id, email, display_name) VALUES (${miaId}, ${email('mia')}, 'Mia')`);
    await db.query(sql`
      INSERT INTO members (workspace_id, user_id, role) VALUES (${ws}, ${miaId}, 'admin')`);
    const mia = await devSignIn(api, email('mia'));
    expect(mia.info).toMatchObject({ workspace: { id: ws }, role: 'admin' });

    const demote = await alice.request(
      `/members/${miaId}/role`,
      jsonMutation('PUT', { role: 'viewer' }),
    );
    expect(demote.status).toBe(200);
    // Mia's session said admin; the database says viewer now.
    const tryAdmin = await mia.request(
      `/members/${alice.info.user.id}/role`,
      jsonMutation('PUT', { role: 'viewer' }),
    );
    expect(tryAdmin.status).toBe(403);
    expect((await mia.request('/members')).status).toBe(200);

    expect((await alice.request(`/members/${miaId}/block`, jsonMutation('POST'))).status).toBe(200);
    expect((await mia.request('/members')).status).toBe(401);
    expect(await db.query(sql`SELECT id FROM sessions WHERE user_id = ${miaId}`)).toEqual([]);
    // Mia has no other workspace: signing in again is refused.
    const again = await devLoginRequest(api, { email: email('mia') });
    expect(again.status).toBe(403);
    expect((await errorOf(again)).message).toBe('errors.auth.blocked');

    expect(await events(miaId)).toEqual([
      {
        event: 'auth.login',
        workspace_id: ws,
        detail: { method: 'development', firstLogin: false },
      },
      {
        event: 'member.role_changed',
        workspace_id: ws,
        detail: { member: miaId, from: 'admin', to: 'viewer' },
      },
      { event: 'member.blocked', workspace_id: ws, detail: { member: miaId } },
      // A blocked member is no longer attributed to the workspace.
      {
        event: 'auth.login_refused',
        workspace_id: null,
        detail: { method: 'development', reason: 'blocked' },
      },
    ]);

    expect((await alice.request(`/members/${miaId}/unblock`, jsonMutation('POST'))).status).toBe(
      200,
    );
    expect((await devLoginRequest(api, { email: email('mia') })).status).toBe(200);
  });

  it('logout deletes the session row and is logged', async () => {
    const api = app();
    const bob = await devSignIn(api, email('bob'));
    expect((await bob.request('/auth/logout', { method: 'POST' })).status).toBe(200);
    expect(
      await db.query(sql`SELECT id FROM sessions WHERE user_id = ${bob.info.user.id}`),
    ).toEqual([]);
    expect((await events(bob.info.user.id)).map((e) => (e as { event: string }).event)).toEqual([
      'auth.login',
      'auth.logout',
    ]);
  });
});
