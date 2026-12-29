// Sign-in, sessions, roles and blocking through the whole API against a real PostgreSQL database
// (the server-core repositories, not the in-memory stand-in). Skipped unless TEST_DATABASE_URL is
// set. It applies pending migrations and adds rows with unique IDs; it never wipes anything (the
// server-core database tests, which do, run before this package's tests in `pnpm -r test`).
import { createLogger } from '@livetables/logger';
import {
  CellId,
  CellValueHistory,
  ChangeHistory,
  CreatedPublicLink,
  CreatedWebhook,
  AiAnswer,
  AiSettings,
  AiUsage,
  CreatedWorkbook,
  DraftDecision,
  DraftList,
  DraftReview,
  DraftSummary,
  EmailUnsubscribed,
  InvitationList,
  InvitationSummary,
  MemberList,
  NotificationEmailSettings,
  NotificationList,
  PublicLinkList,
  PublicView,
  RollbackResult,
  SecretList,
  SecretSummary,
  SessionInfo,
  SnapshotList,
  SnapshotSummary,
  WebhookDelivery,
  WorkbookDetail,
  WorkbookOperationsResult,
  publicLinkTokenOf,
  publicViewPath,
  successEnvelope,
} from '@livetables/contracts';
import {
  SEED,
  SEED_WORKBOOK,
  createDatabase,
  createErrorTracker,
  createMetrics,
  createNotificationDeliveryRepository,
  pingDatabase,
  runMigrations,
  seedDatabase,
  sql,
  type Database,
  vaultKeyringOf,
} from '@livetables/server-core';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI_TASK_CONFIG } from './ai/config.js';
import { createAiGateway } from './ai/gateway.js';
import { createPostgresAiStore } from './ai/store.js';
import { createApp } from './app.js';
import { hashSessionToken, deriveAuthKeys } from './auth/crypto.js';
import { devUserId, oidcUserId } from './auth/identity.js';
import { createOidcClient } from './auth/oidc.js';
import { createPostgresAuthStore } from './auth/store.js';
import { createInMemoryRateLimiter } from './rate-limit/rate-limiter.js';
import { createPostgresSecretStore } from './secrets/store.js';
import { createFakeAiProvider } from './testing/fake-ai-provider.js';
import { createTestProxy } from './testing/fake-proxy.js';
import { createPostgresNotificationStore } from './notifications/store.js';
import { createPostgresPublicLinkStore } from './public-links/store.js';
import { createPostgresWebhookStore } from './webhooks/store.js';
import { createPostgresWorkbookStore } from './workbooks/store.js';
import { createPostgresProductEventStore } from './observability/product-events.js';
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
/** A key made for this run only. */
const keyring = vaultKeyringOf({
  current: 1,
  keys: new Map([[1, randomBytes(32).toString('base64')]]),
});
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
  const aiProvider = createFakeAiProvider();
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
      workbooks: { store: createPostgresWorkbookStore(db), now: () => Date.now() },
      secrets: { store: createPostgresSecretStore(db, keyring) },
      proxy: { proxy: createTestProxy().proxy },
      webhooks: { enabled: true, store: createPostgresWebhookStore(db), limiter },
      notifications: { store: createPostgresNotificationStore(db) },
      publicLinks: { store: createPostgresPublicLinkStore(db), byLink: limiter, byIp: limiter },
      ai: {
        gateway: createAiGateway({
          provider: aiProvider.provider,
          store: createPostgresAiStore(db),
          dailyTokenCap: 1_000_000_000,
          tasks: AI_TASK_CONFIG,
          now: () => Date.now(),
          logger: createLogger({ name: 'api', level: 'silent' }),
        }),
        store: createPostgresAiStore(db),
      },
      observability: {
        metrics: createMetrics(),
        errors: createErrorTracker({ sinks: [] }),
        productEvents: createPostgresProductEventStore(db),
        checkDatabase: () => pingDatabase(db, { now: () => Date.now() }),
        degradationBanner: null,
        metricsToken: null,
        clientErrorLimiter: limiter,
        startedAt: Date.now(),
        clock: () => performance.now(),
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

  it('the development login opens the seeded workspace and its sample workbook', async () => {
    await seedDatabase(db);
    const alice = await devSignIn(app(), SEED.users[0].email);
    expect(alice.info).toMatchObject({ role: 'admin', workspace: { id: SEED.workspaces[0].id } });
    const opened = await alice.request(`/workbooks/${SEED_WORKBOOK.id}`);
    expect(opened.status).toBe(200);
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
    // Mia exists and belongs to Alice's workspace only (added directly, without an invitation).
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

  it('invitations: create, accept moves the session, revoke, logged, IDOR', async () => {
    const api = app();
    const alice = await devSignIn(api, email('inv-alice'), 'Alice');
    const ws = alice.info.workspace.id;
    const bob = await devSignIn(api, email('inv-bob'), 'Bob');
    const ivy = await devSignIn(api, email('inv-ivy'), 'Ivy');
    const create = async (address: string, role: string) => {
      const res = await alice.request(
        '/invitations',
        jsonMutation('POST', { email: address.toUpperCase(), role, locale: 'es' }, randomUUID()),
      );
      expect(res.status).toBe(200);
      return successEnvelope(InvitationSummary).parse(await res.json()).data;
    };
    const invitation = await create(email('inv-ivy'), 'member');
    expect(invitation).toMatchObject({ email: email('inv-ivy'), status: 'pending' });
    const [stored] = await db.query(sql`
      SELECT locale, invited_by, token_hash, email_status FROM invitations
      WHERE workspace_id = ${ws} AND id = ${invitation.id}`);
    expect(stored).toEqual({
      locale: 'es',
      invited_by: alice.info.user.id,
      token_hash: null,
      email_status: 'pending',
    });
    // IDOR: Bob neither lists nor revokes it.
    const bobs = successEnvelope(InvitationList).parse(
      await (await bob.request('/invitations')).json(),
    );
    expect(bobs.data.invitations).toEqual([]);
    const bobRevoke = await bob.request(
      `/invitations/${invitation.id}/revoke`,
      jsonMutation('POST', undefined, randomUUID()),
    );
    expect(bobRevoke.status).toBe(404);

    // As the worker does when it emails the link (marked sent, so no worker claims it here).
    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    await db.query(sql`
      UPDATE invitations SET token_hash = ${tokenHash}, email_status = 'sent'
      WHERE workspace_id = ${ws} AND id = ${invitation.id}`);
    const wrong = await bob.request(
      '/invitations/accept',
      jsonMutation('POST', { token }, randomUUID()),
    );
    expect(wrong.status).toBe(403);
    expect((await errorOf(wrong)).message).toBe('errors.invitations.wrongAccount');
    const accepted = await ivy.request(
      '/invitations/accept',
      jsonMutation('POST', { token }, randomUUID()),
    );
    expect(accepted.status).toBe(200);
    const info = successEnvelope(SessionInfo).parse(await accepted.json()).data;
    expect(info).toMatchObject({ workspace: { id: ws }, role: 'member' });
    const cookie = setCookieValue(accepted, 'lt_session') ?? '';
    // The old session row is gone; the new one works in Alice's workspace.
    expect(
      await db.query(
        sql`SELECT id FROM sessions WHERE id = ${hashSessionToken(deriveAuthKeys(TEST_SESSION_KEY), ivy.token)}`,
      ),
    ).toEqual([]);
    const [session] = await db.query(sql`
      SELECT workspace_id FROM sessions WHERE id = ${hashSessionToken(deriveAuthKeys(TEST_SESSION_KEY), cookie)}`);
    expect(session).toEqual({ workspace_id: ws });
    const members = successEnvelope(MemberList).parse(
      await (await alice.request('/members')).json(),
    );
    expect(members.data.members.map((m) => [m.displayName, m.role])).toContainEqual([
      'Ivy',
      'member',
    ]);

    const other = await create(email('inv-ola'), 'viewer');
    const revoke = await alice.request(
      `/invitations/${other.id}/revoke`,
      jsonMutation('POST', undefined, randomUUID()),
    );
    expect(revoke.status).toBe(200);
    const list = successEnvelope(InvitationList).parse(
      await (await alice.request('/invitations')).json(),
    );
    expect(list.data.invitations).toEqual([]);

    const logged = await db.query(sql`
      SELECT event, user_id, detail FROM security_log
      WHERE workspace_id = ${ws} AND event LIKE 'invitation.%' ORDER BY id`);
    expect(logged).toEqual([
      {
        event: 'invitation.created',
        user_id: alice.info.user.id,
        detail: { invitation: invitation.id, role: 'member' },
      },
      {
        event: 'invitation.accepted',
        user_id: ivy.info.user.id,
        detail: { invitation: invitation.id, role: 'member', again: false },
      },
      {
        event: 'invitation.created',
        user_id: alice.info.user.id,
        detail: { invitation: other.id, role: 'viewer' },
      },
      {
        event: 'invitation.revoked',
        user_id: alice.info.user.id,
        detail: { invitation: other.id },
      },
    ]);
    // The refused accept is logged in Bob's own workspace, and no address is logged at all.
    const refused = await db.query(sql`
      SELECT detail FROM security_log WHERE user_id = ${bob.info.user.id} AND event = 'invitation.accept_refused'`);
    expect(refused).toEqual([{ detail: { reason: 'wrong_account' } }]);
    const leaked = await db.query(sql`
      SELECT 1 FROM security_log WHERE detail::text LIKE ${'%' + run + '@example.com%'}`);
    expect(leaked).toEqual([]);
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

  it('workbooks: create, operations with replay and conflict, soft delete, IDOR', async () => {
    const api = app();
    const ada = await devSignIn(api, email('wb-ada'));
    const eve = await devSignIn(api, email('wb-eve'));
    const created = await ada.request(
      '/workbooks',
      jsonMutation('POST', SEED_WORKBOOK, 'wb-create-0000001'),
    );
    expect(created.status).toBe(200);
    const { id } = successEnvelope(CreatedWorkbook).parse(await created.json()).data;

    const body = {
      baseRevision: 0,
      operations: [
        {
          id: 'op-q1',
          at: '2026-01-01T00:00:00Z',
          kind: 'setCellValue',
          cell: {
            tableId: 'order',
            cellId: 'order-quantity-1',
            rowId: 'order-r1',
            columnId: 'order-quantity',
          },
          presence: 'existing',
          from: { type: 'number', value: '2' },
          to: { type: 'number', value: '4' },
        },
      ],
    };
    const ops = (key: string, who = ada) =>
      who.request(`/workbooks/${id}/operations`, jsonMutation('POST', body, key));
    const first = await ops('wb-ops-000000001');
    expect(first.status).toBe(200);
    const result = successEnvelope(WorkbookOperationsResult).parse(await first.json()).data;
    expect(result.revision).toBe(1);
    expect(result.values.map((v) => v.cellId)).toContain('order-total-4');

    // Replay: same answer, applied once. A new key on the old revision: CONFLICT.
    const replay = await ops('wb-ops-000000001');
    expect(successEnvelope(WorkbookOperationsResult).parse(await replay.json()).data).toEqual(
      result,
    );
    const stale = await ops('wb-ops-000000002');
    expect(stale.status).toBe(409);
    expect((await errorOf(stale)).details).toEqual({ revision: 1 });

    const [header] = await db.query(
      sql`SELECT revision, workspace_id FROM workbooks WHERE id = ${id}`,
    );
    expect(header).toEqual({ revision: 1, workspace_id: ada.info.workspace.id });
    const loaded = await ada.request(`/workbooks/${id}`);
    const workbook = successEnvelope(WorkbookDetail).parse(await loaded.json()).data.workbook;
    const total1 = workbook.tables[1]?.cells.find((c) => c.id === 'order-total-1')?.value;
    expect(total1?.type === 'currency' && Number(total1.amount)).toBe(14);

    // IDOR: Eve (another workspace) can neither see, change nor delete it.
    expect((await eve.request(`/workbooks/${id}`)).status).toBe(404);
    expect((await ops('wb-ops-eve-000001', eve)).status).toBe(404);
    expect(
      (
        await eve.request(
          `/workbooks/${id}`,
          jsonMutation('DELETE', undefined, 'wb-del-eve-000001'),
        )
      ).status,
    ).toBe(404);

    const deleted = await ada.request(
      `/workbooks/${id}`,
      jsonMutation('DELETE', undefined, 'wb-del-000000001'),
    );
    expect(deleted.status).toBe(200);
    expect((await ada.request(`/workbooks/${id}`)).status).toBe(404);
    const [row] = await db.query(
      sql`SELECT deleted_at IS NOT NULL AS deleted FROM workbooks WHERE id = ${id}`,
    );
    expect(row).toEqual({ deleted: true });
  });

  it('product events: signup once, workbook created, first schema once; health sees the database', async () => {
    const api = app();
    const ada = await devSignIn(api, email('pe-ada'));
    // Signing in again is not a second signup.
    await devSignIn(api, email('pe-ada'));
    for (const key of ['pe-create-000001', 'pe-create-000002']) {
      const created = await ada.request('/workbooks', jsonMutation('POST', SEED_WORKBOOK, key));
      expect(created.status).toBe(200);
    }
    const rows = await db.query(sql`
      SELECT event, user_id FROM product_events
      WHERE workspace_id = ${ada.info.workspace.id} ORDER BY id`);
    expect(rows.map((r) => (r as { event: string }).event)).toEqual([
      'signup',
      'workbook_created',
      'first_schema_saved',
      'workbook_created',
    ]);
    expect(rows.every((r) => (r as { user_id: string }).user_id === ada.info.user.id)).toBe(true);

    const health = await api.request('/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      status: 'ok',
      checks: { database: { status: 'ok' } },
      degradationBanner: false,
    });
  });

  it('drafts: a member batch goes to their open draft, an admin batch is logged, IDOR', async () => {
    const api = app();
    const ada = await devSignIn(api, email('dr-ada'), 'Ada');
    const ws = ada.info.workspace.id;
    const eve = await devSignIn(api, email('dr-eve'));
    // Max (member) and Val (viewer) belong to Ada's workspace only.
    for (const [who, role] of [
      ['dr-max', 'member'],
      ['dr-val', 'viewer'],
    ] as const) {
      const userId = devUserId(email(who));
      await db.query(sql`
        INSERT INTO users (id, email, display_name) VALUES (${userId}, ${email(who)}, ${who})`);
      await db.query(sql`
        INSERT INTO members (workspace_id, user_id, role) VALUES (${ws}, ${userId}, ${role})`);
    }
    const max = await devSignIn(api, email('dr-max'));
    const val = await devSignIn(api, email('dr-val'));
    const created = await ada.request(
      '/workbooks',
      jsonMutation('POST', SEED_WORKBOOK, 'dr-create-0000001'),
    );
    const { id } = successEnvelope(CreatedWorkbook).parse(await created.json()).data;
    const quantity = (opId: string, from: string, to: string, baseRevision: number) => ({
      baseRevision,
      operations: [
        {
          id: opId,
          at: '2026-01-01T00:00:00Z',
          kind: 'setCellValue',
          cell: {
            tableId: 'order',
            cellId: 'order-quantity-1',
            rowId: 'order-r1',
            columnId: 'order-quantity',
          },
          presence: 'existing',
          from: { type: 'number', value: from },
          to: { type: 'number', value: to },
        },
      ],
    });
    const post = (who: typeof ada, body: unknown, key: string) =>
      who.request(`/workbooks/${id}/operations`, jsonMutation('POST', body, key));
    const view = async (who: typeof ada) =>
      successEnvelope(WorkbookDetail).parse(await (await who.request(`/workbooks/${id}`)).json())
        .data;
    const quantityOf = (detail: {
      workbook: { tables: { cells: { id: string; value: unknown }[] }[] };
    }) => detail.workbook.tables[1]?.cells.find((c) => c.id === 'order-quantity-1')?.value;

    // Max's batch is stored on his draft; main stays at revision 0 with nothing logged.
    const drafted = await post(max, quantity('dr-op-1', '2', '9', 0), 'dr-ops-max-00001');
    expect(drafted.status).toBe(200);
    const result = successEnvelope(WorkbookOperationsResult).parse(await drafted.json()).data;
    expect(result.revision).toBe(0);
    const [branch] = await db.query(sql`
      SELECT id, author_id, base_revision, status FROM branches
      WHERE workspace_id = ${ws} AND workbook_id = ${id}`);
    expect(branch).toEqual({
      id: result.draftId,
      author_id: max.info.user.id,
      base_revision: 0,
      status: 'open',
    });
    expect(
      await db.query(sql`
        SELECT seq, operation->>'id' AS op, author_id, base_revision FROM branch_changes
        WHERE workspace_id = ${ws} AND branch_id = ${result.draftId ?? ''}`),
    ).toEqual([{ seq: 1, op: 'dr-op-1', author_id: max.info.user.id, base_revision: 0 }]);
    expect(await db.query(sql`SELECT revision FROM workbooks WHERE id = ${id}`)).toEqual([
      { revision: 0 },
    ]);
    expect(await db.query(sql`SELECT 1 FROM operations_log WHERE workbook_id = ${id}`)).toEqual([]);

    // Only Max sees main plus his draft.
    const maxView = await view(max);
    expect(quantityOf(maxView)).toEqual({ type: 'number', value: '9' });
    expect(maxView.draft).toMatchObject({ branchId: result.draftId, changes: 1, skipped: [] });
    for (const who of [ada, val]) {
      const other = await view(who);
      expect(other.draft).toBeUndefined();
      expect(quantityOf(other)).toEqual({ type: 'number', value: '2' });
    }

    // Val (viewer) cannot write; Eve (another workspace) does not find the workbook.
    expect((await post(val, quantity('dr-op-2', '2', '5', 0), 'dr-ops-val-00001')).status).toBe(
      403,
    );
    expect((await post(eve, quantity('dr-op-3', '2', '5', 0), 'dr-ops-eve-00001')).status).toBe(
      404,
    );
    expect((await eve.request(`/workbooks/${id}`)).status).toBe(404);

    // Ada's batch applies to main and is logged with the new revision and her as author.
    expect((await post(ada, quantity('dr-op-4', '2', '4', 0), 'dr-ops-ada-00001')).status).toBe(
      200,
    );
    expect(
      await db.query(sql`
        SELECT revision, seq, operation->>'id' AS op, author_id FROM operations_log
        WHERE workspace_id = ${ws} AND workbook_id = ${id}`),
    ).toEqual([{ revision: 1, seq: 0, op: 'dr-op-4', author_id: ada.info.user.id }]);
    // Max's change no longer applies to main: his view leaves it out and says so.
    const overtaken = await view(max);
    expect(quantityOf(overtaken)).toEqual({ type: 'number', value: '4' });
    expect(overtaken.draft).toMatchObject({ changes: 1, skipped: ['dr-op-1'] });
  });

  it('approval: submit, review a conflict, approve in one revision with the author, reject, IDOR', async () => {
    const api = app();
    const ada = await devSignIn(api, email('ap-ada'), 'Ada');
    const ws = ada.info.workspace.id;
    const eve = await devSignIn(api, email('ap-eve'));
    for (const [who, role] of [
      ['ap-max', 'member'],
      ['ap-mia', 'member'],
    ] as const) {
      const userId = devUserId(email(who));
      await db.query(sql`
        INSERT INTO users (id, email, display_name) VALUES (${userId}, ${email(who)}, ${who})`);
      await db.query(sql`
        INSERT INTO members (workspace_id, user_id, role) VALUES (${ws}, ${userId}, ${role})`);
    }
    const max = await devSignIn(api, email('ap-max'));
    const mia = await devSignIn(api, email('ap-mia'));
    const created = await ada.request(
      '/workbooks',
      jsonMutation('POST', SEED_WORKBOOK, 'ap-create-0000001'),
    );
    const { id } = successEnvelope(CreatedWorkbook).parse(await created.json()).data;
    const quantity = (opId: string, row: number, from: string, to: string) => ({
      id: opId,
      at: '2026-01-01T00:00:00Z',
      kind: 'setCellValue',
      cell: {
        tableId: 'order',
        cellId: `order-quantity-${String(row)}`,
        rowId: `order-r${String(row)}`,
        columnId: 'order-quantity',
      },
      presence: 'existing',
      from: { type: 'number', value: from },
      to: { type: 'number', value: to },
    });
    const post = (who: typeof ada, path: string, body: unknown, key: string) =>
      who.request(`/workbooks/${id}${path}`, jsonMutation('POST', body, key));

    // Max changes quantities 1 and 2 and submits; Mia changes quantity 3 and submits.
    const ops = {
      baseRevision: 0,
      operations: [quantity('ap-1', 1, '2', '9'), quantity('ap-2', 2, '1', '5')],
    };
    expect((await post(max, '/operations', ops, 'ap-ops-max-00001')).status).toBe(200);
    const maxDraft = successEnvelope(DraftSummary).parse(
      await (await post(max, '/draft/submit', { name: 'Max fixes' }, 'ap-sub-max-00001')).json(),
    ).data;
    expect(maxDraft).toMatchObject({ status: 'submitted', authorName: 'ap-max', changes: 2 });
    const miaOps = { baseRevision: 0, operations: [quantity('ap-3', 3, '3', '6')] };
    expect((await post(mia, '/operations', miaOps, 'ap-ops-mia-00001')).status).toBe(200);
    const miaDraft = successEnvelope(DraftSummary).parse(
      await (await post(mia, '/draft/submit', { name: 'Cake' }, 'ap-sub-mia-00001')).json(),
    ).data;

    // Ada changes quantity 1 on main after both drafts started.
    const adaOps = { baseRevision: 0, operations: [quantity('ap-4', 1, '2', '4')] };
    expect((await post(ada, '/operations', adaOps, 'ap-ops-ada-00001')).status).toBe(200);

    const list = successEnvelope(DraftList).parse(
      await (await ada.request(`/workbooks/${id}/drafts`)).json(),
    ).data;
    expect(list.drafts.map((d) => d.branchId)).toEqual([maxDraft.branchId, miaDraft.branchId]);
    expect((await max.request(`/workbooks/${id}/drafts`)).status).toBe(403);
    expect((await eve.request(`/workbooks/${id}/drafts/${maxDraft.branchId}`)).status).toBe(404);

    const review = successEnvelope(DraftReview).parse(
      await (await ada.request(`/workbooks/${id}/drafts/${maxDraft.branchId}`)).json(),
    ).data;
    expect(review.conflicts.map((c) => [c.key, c.reason, c.operations])).toEqual([
      ['cell:order:order-r1:order-quantity', 'changedOnMain', ['ap-1']],
    ]);
    const approve = (resolutions: unknown[], key: string) =>
      post(
        ada,
        `/drafts/${maxDraft.branchId}/approve`,
        { baseRevision: 1, resolutions, note: 'ok' },
        key,
      );
    expect((await approve([], 'ap-approve-00001')).status).toBe(409);
    const approved = await approve(
      [{ key: 'cell:order:order-r1:order-quantity', choice: 'draft' }],
      'ap-approve-00002',
    );
    expect(approved.status).toBe(200);
    expect(successEnvelope(DraftDecision).parse(await approved.json()).data.revision).toBe(2);

    // One new revision with both Changes, logged with Max as author and the draft's name.
    expect(
      await db.query(sql`
        SELECT revision, seq, operation->>'id' AS op, author_id, author_name, branch_id, branch_name
        FROM operations_log WHERE workspace_id = ${ws} AND workbook_id = ${id} AND revision = 2
        ORDER BY seq`),
    ).toEqual(
      ['ap-1', 'ap-2'].map((op, seq) => ({
        revision: 2,
        seq,
        op,
        author_id: max.info.user.id,
        author_name: 'ap-max',
        branch_id: maxDraft.branchId,
        branch_name: 'Max fixes',
      })),
    );
    expect(
      await db.query(sql`
        SELECT status, decided_by, note, merged_revision FROM branches
        WHERE workspace_id = ${ws} AND id = ${maxDraft.branchId}`),
    ).toEqual([
      { status: 'approved', decided_by: ada.info.user.id, note: 'ok', merged_revision: 2 },
    ]);

    // Rejecting Mia's draft leaves main and every other draft as they are.
    const rejected = await post(
      ada,
      `/drafts/${miaDraft.branchId}/reject`,
      { note: 'no' },
      'ap-reject-000000001',
    );
    expect(rejected.status).toBe(200);
    expect(
      await db.query(sql`
        SELECT id, status FROM branches WHERE workspace_id = ${ws} AND workbook_id = ${id}
        ORDER BY id`),
    ).toEqual(
      [
        { id: maxDraft.branchId, status: 'approved' },
        { id: miaDraft.branchId, status: 'rejected' },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
    expect(await db.query(sql`SELECT revision FROM workbooks WHERE id = ${id}`)).toEqual([
      { revision: 2 },
    ]);
    const again = await post(ada, `/drafts/${miaDraft.branchId}/reject`, {}, 'ap-reject-000000002');
    expect((await errorOf(again)).message).toBe('errors.draft.notSubmitted');
  });

  it('history: member snapshots with unique names, admin rollback as a new revision, IDOR', async () => {
    const api = app();
    const ann = await devSignIn(api, email('hi-ann'), 'Ann');
    const ws = ann.info.workspace.id;
    const eve = await devSignIn(api, email('hi-eve'));
    const memberId = devUserId(email('hi-max'));
    await db.query(sql`
      INSERT INTO users (id, email, display_name) VALUES (${memberId}, ${email('hi-max')}, 'Max')`);
    await db.query(sql`
      INSERT INTO members (workspace_id, user_id, role) VALUES (${ws}, ${memberId}, 'member')`);
    const max = await devSignIn(api, email('hi-max'));
    const created = await ann.request(
      '/workbooks',
      jsonMutation('POST', SEED_WORKBOOK, 'hi-create-0000001'),
    );
    const { id } = successEnvelope(CreatedWorkbook).parse(await created.json()).data;
    const post = (who: typeof ann, path: string, body: unknown, key: string) =>
      who.request(`/workbooks/${id}${path}`, jsonMutation('POST', body, key));
    const quantity = (opId: string, from: string, to: string) => ({
      id: opId,
      at: '2026-01-01T00:00:00Z',
      kind: 'setCellValue',
      cell: {
        tableId: 'order',
        cellId: 'order-quantity-1',
        rowId: 'order-r1',
        columnId: 'order-quantity',
      },
      presence: 'existing',
      from: { type: 'number', value: from },
      to: { type: 'number', value: to },
    });
    const load = async () =>
      successEnvelope(WorkbookDetail).parse(await (await ann.request(`/workbooks/${id}`)).json())
        .data.workbook;
    const original = await load();

    const one = { baseRevision: 0, operations: [quantity('hi-1', '2', '9')] };
    expect((await post(ann, '/operations', one, 'hi-ops-000000001')).status).toBe(200);
    // Max (a member) takes a snapshot; the name is taken for the workbook, case ignored.
    const snap = await post(max, '/snapshots', { name: 'Nine' }, 'hi-snap-00000001');
    expect(snap.status).toBe(200);
    const taken = successEnvelope(SnapshotSummary).parse(await snap.json()).data;
    expect(taken).toMatchObject({ revision: 1, createdBy: memberId, createdByName: 'Max' });
    const twice = await post(ann, '/snapshots', { name: 'nine' }, 'hi-snap-00000002');
    expect((await errorOf(twice)).message).toBe('errors.snapshot.nameTaken');
    const two = { baseRevision: 1, operations: [quantity('hi-2', '9', '4')] };
    expect((await post(ann, '/operations', two, 'hi-ops-000000002')).status).toBe(200);

    // Only admins roll back; Ann goes back to the snapshot, then to before every change.
    const toSnapshot = { baseRevision: 2, target: { kind: 'snapshot', snapshotId: taken.id } };
    expect((await post(max, '/rollback', toSnapshot, 'hi-back-00000001')).status).toBe(403);
    expect((await post(eve, '/rollback', toSnapshot, 'hi-back-00000002')).status).toBe(404);
    const back = await post(ann, '/rollback', toSnapshot, 'hi-back-00000003');
    expect(successEnvelope(RollbackResult).parse(await back.json()).data).toEqual({
      revision: 3,
      restoredRevision: 1,
      undone: 1,
    });
    const toStart = { baseRevision: 3, target: { kind: 'revision', revision: 0 } };
    expect((await post(ann, '/rollback', toStart, 'hi-back-00000004')).status).toBe(200);
    expect({ ...(await load()), revision: 0 }).toEqual(original);
    expect(
      await db.query(sql`
        SELECT revision, author_id, rollback_revision, rollback_snapshot_id, rollback_snapshot_name
        FROM operations_log WHERE workspace_id = ${ws} AND workbook_id = ${id} AND revision >= 3
        ORDER BY revision, seq`),
    ).toEqual([
      {
        revision: 3,
        author_id: ann.info.user.id,
        rollback_revision: 1,
        rollback_snapshot_id: taken.id,
        rollback_snapshot_name: 'Nine',
      },
      ...[0, 1, 2].map(() => ({
        revision: 4,
        author_id: ann.info.user.id,
        rollback_revision: 0,
        rollback_snapshot_id: null,
        rollback_snapshot_name: null,
      })),
    ]);

    const history = successEnvelope(ChangeHistory).parse(
      await (await max.request(`/workbooks/${id}/history`)).json(),
    ).data;
    expect(history.revisions.map((r) => [r.revision, r.operations, r.rollback?.revision])).toEqual([
      [4, 3, 0],
      [3, 1, 1],
      [2, 1, undefined],
      [1, 1, undefined],
    ]);
    expect(
      successEnvelope(SnapshotList).parse(
        await (await eve.request(`/workbooks/${id}/snapshots`)).json(),
      ).data.snapshots,
    ).toEqual([]);
    expect(
      successEnvelope(ChangeHistory).parse(
        await (await eve.request(`/workbooks/${id}/history`)).json(),
      ).data.revisions,
    ).toEqual([]);
    const past = successEnvelope(CellValueHistory).parse(
      await (await max.request(`/workbooks/${id}/tables/order/cells/order-total-1/history`)).json(),
    ).data;
    expect(past).toMatchObject({ tableId: 'order', cellId: 'order-total-1' });
  });

  it('AI: explain meters tokens per member, settings are admin-only and logged, IDOR', async () => {
    const api = app();
    const ann = await devSignIn(api, email('ai-ann'), 'Ann');
    const eve = await devSignIn(api, email('ai-eve'));
    const created = await ann.request(
      '/workbooks',
      jsonMutation('POST', SEED_WORKBOOK, 'ai-create-0000001'),
    );
    const { id } = successEnvelope(CreatedWorkbook).parse(await created.json()).data;
    const asked = await ann.request(
      `/workbooks/${id}/ai/explain`,
      jsonMutation('POST', { question: 'What is computed?' }, 'ai-explain-000001'),
    );
    expect(asked.status).toBe(200);
    expect(successEnvelope(AiAnswer).parse(await asked.json()).data.tokens).toEqual({
      input: 100,
      output: 20,
    });
    const usage = successEnvelope(AiUsage).parse(await (await ann.request('/ai/usage')).json());
    expect(usage.data).toMatchObject({ settings: { includeSampleValues: false }, available: true });
    expect(usage.data.today).toEqual({ input: 100, output: 20 });
    const eves = successEnvelope(AiUsage).parse(await (await eve.request('/ai/usage')).json());
    expect(eves.data.today).toEqual({ input: 0, output: 0 });
    const intruder = await eve.request(
      `/workbooks/${id}/ai/explain`,
      jsonMutation('POST', { question: 'What is computed?' }, 'ai-explain-000002'),
    );
    expect(intruder.status).toBe(404);
    const changed = await ann.request(
      '/ai/settings',
      jsonMutation('PUT', { includeSampleValues: true }, 'ai-settings-00001'),
    );
    expect(successEnvelope(AiSettings).parse(await changed.json()).data).toEqual({
      includeSampleValues: true,
    });
    expect(await events(ann.info.user.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: 'ai.settings_changed',
          workspace_id: ann.info.workspace.id,
          detail: { includeSampleValues: true },
        }),
      ]),
    );
    const eveSettings = successEnvelope(AiUsage).parse(
      await (await eve.request('/ai/usage')).json(),
    );
    expect(eveSettings.data.settings).toEqual({ includeSampleValues: false });
  });

  it('secrets: stored encrypted, metadata only in responses, logged, IDOR', async () => {
    const api = app();
    const ada = await devSignIn(api, email('sec-ada'));
    const eve = await devSignIn(api, email('sec-eve'));
    const value = `sk-live-${run}-plaintext`;
    const created = await ada.request(
      '/secrets',
      jsonMutation('POST', { name: 'Weather API', value }, 'sec-create-000001'),
    );
    expect(created.status).toBe(200);
    const createdText = await created.text();
    expect(createdText).not.toContain(value);
    const secret = successEnvelope(SecretSummary).parse(JSON.parse(createdText)).data;

    const retry = await ada.request(
      '/secrets',
      jsonMutation('POST', { name: 'Weather API', value }, 'sec-create-000001'),
    );
    expect(successEnvelope(SecretSummary).parse(await retry.json()).data).toEqual(secret);

    const [stored] = await db.query(sql`
      SELECT key_version, encode(ciphertext, 'escape') AS text FROM secrets WHERE id = ${secret.id}`);
    expect(stored).toMatchObject({ key_version: 1 });
    expect(JSON.stringify(stored)).not.toContain(value);

    const listed = await ada.request('/secrets');
    const listText = await listed.text();
    expect(listText).not.toContain(value);
    expect(successEnvelope(SecretList).parse(JSON.parse(listText)).data.secrets).toEqual([secret]);
    expect(
      successEnvelope(SecretList).parse(await (await eve.request('/secrets')).json()).data,
    ).toEqual({ secrets: [] });

    const replace = (who: typeof ada, key: string) =>
      who.request(`/secrets/${secret.id}`, jsonMutation('PUT', { value: 'next' }, key));
    expect((await replace(eve, 'sec-replace-eve-01')).status).toBe(404);
    expect((await replace(ada, 'sec-replace-00001')).status).toBe(200);
    const remove = (who: typeof ada, key: string) =>
      who.request(`/secrets/${secret.id}`, jsonMutation('DELETE', undefined, key));
    expect((await remove(eve, 'sec-delete-eve-001')).status).toBe(404);
    expect((await remove(ada, 'sec-delete-000001')).status).toBe(200);
    expect(await db.query(sql`SELECT id FROM secrets WHERE id = ${secret.id}`)).toEqual([]);

    const logged = await db.query(sql`
      SELECT event, detail FROM security_log WHERE detail ->> 'ref' = ${secret.id} ORDER BY id`);
    expect(logged).toEqual([
      { event: 'secret.created', detail: { ref: secret.id, name: 'Weather API' } },
      { event: 'secret.replaced', detail: { ref: secret.id, name: 'Weather API' } },
      { event: 'secret.deleted', detail: { ref: secret.id, name: 'Weather API' } },
    ]);
  });

  it('webhooks: token stored hashed, signed delivery requests a run once, revoke, IDOR', async () => {
    const api = app();
    const ada = await devSignIn(api, email('hook-ada'));
    const eve = await devSignIn(api, email('hook-eve'));
    const live = 'order-total-1';
    const workbook = {
      ...SEED_WORKBOOK,
      tables: SEED_WORKBOOK.tables.map((t) => ({
        ...t,
        cells: t.cells.map((c) =>
          c.id === live
            ? {
                ...c,
                settings: {
                  paused: false,
                  triggerOnDependencyChange: true,
                  webhookTrigger: true,
                  historyEnabled: false,
                },
              }
            : c,
        ),
      })),
    };
    const made = await ada.request(
      '/workbooks',
      jsonMutation('POST', workbook, 'hook-wb-00000001'),
    );
    const { id } = successEnvelope(CreatedWorkbook).parse(await made.json()).data;
    const cellPath = `/workbooks/${id}/cells/${live}/webhooks`;

    expect(
      (await eve.request(cellPath, jsonMutation('POST', undefined, 'hook-eve-00000001'))).status,
    ).toBe(404);
    const res = await ada.request(cellPath, jsonMutation('POST', undefined, 'hook-new-00000001'));
    expect(res.status).toBe(200);
    const hook = successEnvelope(CreatedWebhook).parse(await res.json()).data;
    const token = hook.path.slice('/hooks/'.length);
    const [stored] = await db.query(sql`
      SELECT token_hash FROM webhook_tokens WHERE id = ${hook.webhook.id}`);
    expect(stored).toEqual({ token_hash: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown });
    expect(JSON.stringify(stored)).not.toContain(token);

    const body = `{"run":"${run}"}`;
    const deliver = () =>
      api.request(hook.path, {
        method: 'POST',
        headers: {
          'X-LiveTables-Signature': `sha256=${createHmac('sha256', hook.signingKey).update(body).digest('hex')}`,
        },
        body,
      });
    const first = await deliver();
    expect(first.status).toBe(200);
    expect(successEnvelope(WebhookDelivery).parse(await first.json()).data.status).toBe('queued');
    const [cell] = await db.query(sql`
      SELECT run_requested_at IS NOT NULL AS requested FROM cell_schemas
      WHERE workbook_id = ${id} AND cell_id = ${live}`);
    expect(cell).toEqual({ requested: true });
    const again = await deliver();
    expect(successEnvelope(WebhookDelivery).parse(await again.json()).data.status).toBe(
      'duplicate',
    );

    const revoke = (who: typeof ada, key: string) =>
      who.request(`${cellPath}/${hook.webhook.id}`, jsonMutation('DELETE', undefined, key));
    expect((await revoke(eve, 'hook-del-eve-00001')).status).toBe(404);
    expect((await revoke(ada, 'hook-del-0000001')).status).toBe(200);
    expect((await deliver()).status).toBe(404);
    const logged = await db.query(sql`
      SELECT event FROM security_log WHERE detail ->> 'id' = ${hook.webhook.id} ORDER BY id`);
    expect(logged).toEqual([{ event: 'webhook.created' }, { event: 'webhook.revoked' }]);
  });

  it('public links: stored hashed, viewed without a session, reported once, revoked, IDOR', async () => {
    const api = app();
    const ada = await devSignIn(api, email('pub-ada'));
    const eve = await devSignIn(api, email('pub-eve'));
    const made = await ada.request(
      '/workbooks',
      jsonMutation('POST', SEED_WORKBOOK, 'pub-wb-000000001'),
    );
    const { id } = successEnvelope(CreatedWorkbook).parse(await made.json()).data;
    const linksPath = `/workbooks/${id}/public-links`;
    const body = { tableId: 'order', expiresAt: null };

    expect((await eve.request(linksPath, jsonMutation('POST', body, randomUUID()))).status).toBe(
      404,
    );
    const res = await ada.request(linksPath, jsonMutation('POST', body, randomUUID()));
    expect(res.status).toBe(200);
    const created = successEnvelope(CreatedPublicLink).parse(await res.json()).data;
    const token = publicLinkTokenOf(new URL(created.url).hash) ?? '';
    const [stored] = await db.query(sql`
      SELECT token_hash FROM public_links WHERE id = ${created.link.id}`);
    expect(stored).toEqual({ token_hash: createHash('sha256').update(token).digest('hex') });

    const visit = () => api.request(publicViewPath(token));
    const seen = await visit();
    expect(seen.status).toBe(200);
    const text = await seen.text();
    expect(
      successEnvelope(PublicView)
        .parse(JSON.parse(text))
        .data.tables.map((t) => t.id),
    ).toEqual(['order']);
    expect(text).not.toContain('schema');

    const report = () =>
      api.request(`${publicViewPath(token)}/reports`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': randomUUID(),
          'X-CSRF-Token': 'none',
        },
        body: JSON.stringify({ reason: 'spam', details: 'Ads' }),
      });
    expect((await report()).status).toBe(200);
    expect((await report()).status).toBe(200);
    const reports = await db.query(sql`
      SELECT reason, details, reporter_hash FROM abuse_reports WHERE link_id = ${created.link.id}`);
    expect(reports).toEqual([
      {
        reason: 'spam',
        details: 'Ads',
        reporter_hash: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
      },
    ]);
    const listed = successEnvelope(PublicLinkList).parse(
      await (await eve.request(linksPath)).json(),
    );
    expect(listed.data.links).toEqual([]);

    const revoke = (who: typeof ada) =>
      who.request(
        `${linksPath}/${created.link.id}`,
        jsonMutation('DELETE', undefined, randomUUID()),
      );
    expect((await revoke(eve)).status).toBe(404);
    expect((await revoke(ada)).status).toBe(200);
    expect((await visit()).status).toBe(404);
    const logged = await db.query(sql`
      SELECT event FROM security_log WHERE detail ->> 'link' = ${created.link.id} ORDER BY id`);
    expect(logged).toEqual([{ event: 'public_link.created' }, { event: 'public_link.revoked' }]);
  });

  it('notifications: only the member’s own, read state, email settings and unsubscribe', async () => {
    const api = app();
    const ada = await devSignIn(api, email('note-ada'));
    const eve = await devSignIn(api, email('note-eve'));
    const made = await ada.request(
      '/workbooks',
      jsonMutation('POST', SEED_WORKBOOK, 'note-wb-00000001'),
    );
    const { id } = successEnvelope(CreatedWorkbook).parse(await made.json()).data;
    await db.query(sql`UPDATE users SET email_confirmed_at = now() WHERE id = ${ada.info.user.id}`);
    // As the worker records them after a run: Eve is no member of Ada's workspace.
    const recorded = await createNotificationDeliveryRepository(db).recordNotifications({
      workspaceId: ada.info.workspace.id,
      workbookId: id,
      cellId: CellId.parse('order-total-1'),
      at: new Date(),
      requests: [
        {
          channel: 'email',
          message: `Hello ${run}`,
          recipients: [ada.info.user.id, eve.info.user.id],
          emailAllowed: true,
        },
      ],
    });
    expect(recorded).toMatchObject({ status: 'recorded', created: 1, emails: 1 });

    const List = successEnvelope(NotificationList);
    const list = List.parse(await (await ada.request('/notifications')).json()).data;
    expect(list.unread).toBe(1);
    const [note] = list.notifications;
    expect(note).toMatchObject({ message: `Hello ${run}`, email: true, readAt: null });
    if (note === undefined) throw new Error('expected a notification');
    expect(List.parse(await (await eve.request('/notifications')).json()).data.unread).toBe(0);
    const readPath = `/notifications/${note.id}/read`;
    expect(
      (await eve.request(readPath, jsonMutation('POST', undefined, 'note-read-eve-00000001')))
        .status,
    ).toBe(404);
    expect(
      (await ada.request(readPath, jsonMutation('POST', undefined, 'note-read-ada-00000001')))
        .status,
    ).toBe(200);
    expect(List.parse(await (await ada.request('/notifications')).json()).data.unread).toBe(0);

    const Settings = successEnvelope(NotificationEmailSettings);
    const settings = await ada.request(
      '/notifications/email',
      jsonMutation('PUT', { enabled: true, locale: 'es' }, 'note-email-000000001'),
    );
    expect(Settings.parse(await settings.json()).data).toEqual({
      enabled: true,
      locale: 'es',
      addressConfirmed: true,
      paused: false,
    });

    // The email's one-click unsubscribe link, as a mail program posts it (no cookie, no CSRF).
    const token = randomBytes(32).toString('base64url');
    await db.query(sql`
      UPDATE emails SET unsubscribe_token_hash = ${createHash('sha256').update(token).digest('hex')}
      WHERE user_id = ${ada.info.user.id}`);
    const unsubscribed = await api.request(`/email/unsubscribe/${token}`, { method: 'POST' });
    expect(unsubscribed.status).toBe(200);
    expect(successEnvelope(EmailUnsubscribed).parse(await unsubscribed.json()).data).toEqual({
      unsubscribed: true,
    });
    const after = Settings.parse(await (await ada.request('/notifications/email')).json()).data;
    expect(after.enabled).toBe(false);
    // The pending email is not sent now.
    await db.query(sql`DELETE FROM emails WHERE user_id = ${ada.info.user.id}`);
  });
});
