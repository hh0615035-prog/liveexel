// Runs the migrations and every repository against a real PostgreSQL database, with access
// (IDOR) tests. Skipped unless TEST_DATABASE_URL is set; it then DELETES EVERYTHING in that
// database, so it refuses any database whose name does not end in "_test".
import { createHash } from 'node:crypto';
import {
  AbuseReportId,
  BranchId,
  CellId,
  Operation,
  SnapshotId,
  IdempotencyKey,
  InvitationId,
  PublicLinkId,
  abuseReportsToDisableLink,
  maxAiChatMessagesPerCell,
  maxPublicLinksPerWorkbook,
  NotificationId,
  SecretRef,
  TableId,
  UserId,
  WebhookId,
  Workbook,
  WorkbookId,
  WorkspaceId,
  emailsPerWorkspacePerDay,
  invitationExpiryHours,
  invitationsPerWorkspacePerDay,
  maxEmailSendAttempts,
  maxWebhookTokensPerCell,
  notificationsPerUserPerHour,
  notificationsPerWorkspacePerHour,
  notifyCellCooldownSeconds,
  type Cell,
  type CellValue,
} from '@livetables/contracts';
import { createLogger } from '@livetables/logger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor.js';
import { createDatabase, type Database, type Queryable } from './db/database.js';
import { sql, type SqlQuery } from './db/sql.js';
import { runMigrations } from './migrate.js';
import { createAuthRepository, type VerifiedIdentity } from './repositories/auth.js';
import { createAiRepository } from './repositories/ai.js';
import { createAiChatRepository } from './repositories/ai-chat.js';
import { createBranchRepository } from './repositories/branches.js';
import { createCellHistoryRepository, type CellAddress } from './repositories/cell-history.js';
import { createEmailUnsubscribeRepository } from './repositories/email-unsubscribe.js';
import { createIdempotencyRepository } from './repositories/idempotency.js';
import { createInvitationDeliveryRepository } from './repositories/invitation-delivery.js';
import { createInvitationRepository } from './repositories/invitations.js';
import {
  createNotificationDeliveryRepository,
  type NotifyRequestInput,
} from './repositories/notification-delivery.js';
import { createNotificationRepository } from './repositories/notifications.js';
import { createOperationLogRepository } from './repositories/operations-log.js';
import { createProductEventRepository } from './repositories/product-events.js';
import { createPublicLinkRepository } from './repositories/public-links.js';
import { createPublicViewRepository } from './repositories/public-view.js';
import { createRequestLogRepository } from './repositories/request-log.js';
import { createSecretRotationRepository } from './repositories/secret-rotation.js';
import { createSecretRepository } from './repositories/secrets.js';
import { createSecurityLogRepository } from './repositories/security-log.js';
import { createSnapshotRepository } from './repositories/snapshots.js';
import { createWebhookDeliveryRepository } from './repositories/webhook-delivery.js';
import { createWebhookRepository } from './repositories/webhooks.js';
import { createWorkbookRepository } from './repositories/workbooks.js';
import { createWorkerRepository } from './repositories/worker.js';
import { createWorkspaceRepository } from './repositories/workspaces.js';
import { migrateScript, seedScript } from './scripts.js';
import { SEED, SEED_ACTOR, SEED_WORKBOOK, seedDatabase } from './seed.js';
import { inStoredOrder } from './workbook-parts.js';

const url = process.env['TEST_DATABASE_URL'] ?? '';

const quietLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** Wraps a database so tests can see which statements ran. */
const recording = (db: Database) => {
  const statements: SqlQuery[] = [];
  const record = (target: Queryable): Queryable => ({
    query: (statement) => {
      statements.push(statement);
      return target.query(statement);
    },
  });
  const wrapped: Database = {
    ...record(db),
    transaction: (work, options) => db.transaction((tx) => work(record(tx)), options),
    close: () => db.close(),
  };
  return { db: wrapped, statements };
};

const aliceWs = SEED.workspaces[0].id;
const alice: Actor = SEED_ACTOR;
const bob: Actor = { userId: SEED.users[1].id, workspaceId: SEED.workspaces[1].id, role: 'admin' };
/** Bob claiming Alice's workspace: a forged or stale session. Never a member there. */
const forged: Actor = { ...bob, workspaceId: aliceWs };
const carol: Actor = { userId: UserId.parse('test-carol'), workspaceId: aliceWs, role: 'viewer' };
const dave: Actor = { userId: UserId.parse('test-dave'), workspaceId: aliceWs, role: 'member' };
/** Dave's session says admin, but the database says member. */
const demoted: Actor = { ...dave, role: 'admin' };

const key0 = IdempotencyKey.parse('test-key-blocked-0000');
const hash0 = 'd'.repeat(64);

/** The identity of a user who already exists (the personal workspace ID is never used). */
const seededIdentity = (userId: UserId, email: string): VerifiedIdentity => ({
  userId,
  email,
  displayName: email,
  personalWorkspaceId: WorkspaceId.parse('test-unused-ws'),
});

const text = (value: string): CellValue => ({ type: 'text', value });

const withCellValue = (workbook: Workbook, cellId: string, value: CellValue): Workbook => ({
  ...workbook,
  tables: workbook.tables.map((t) => ({
    ...t,
    cells: t.cells.map((c) => (c.id === cellId ? { ...c, value } : c)),
  })),
});

const withCell = (workbook: Workbook, cellId: string, change: (c: Cell) => Cell): Workbook => ({
  ...workbook,
  tables: workbook.tables.map((t) => ({
    ...t,
    cells: t.cells.map((c) => (c.id === cellId ? change(c) : c)),
  })),
});

let counter = 0;
/** The seed workbook under a new id, so tests do not share state. */
const freshWorkbook = (): Workbook => {
  counter += 1;
  return { ...SEED_WORKBOOK, id: WorkbookId.parse(`test-wb-${String(counter)}`) };
};

describe('in CI', () => {
  // GitHub Actions sets CI=true and starts a Postgres service: the tests below must not be skipped.
  it.runIf(process.env['CI'] === 'true')('has a test database', () => {
    expect(url).not.toBe('');
  });
});

describe.skipIf(url === '')('PostgreSQL', () => {
  let db: Database;

  beforeAll(async () => {
    const name = new URL(url).pathname.slice(1);
    if (!name.endsWith('_test')) {
      throw new Error('TEST_DATABASE_URL must name a database ending in "_test" (it is wiped)');
    }
    db = createDatabase({ url });
    await db.query(sql`DROP SCHEMA public CASCADE`);
    await db.query(sql`CREATE SCHEMA public`);
    await runMigrations({ databaseUrl: url, log: quietLog });
    await seedDatabase(db);
    await db.query(sql`
      INSERT INTO users (id, email, display_name) VALUES
        ('test-carol', 'carol@example.com', 'Carol'), ('test-dave', 'dave@example.com', 'Dave')`);
    await db.query(sql`
      INSERT INTO members (workspace_id, user_id, role) VALUES
        (${aliceWs}, 'test-carol', 'viewer'), (${aliceWs}, 'test-dave', 'member')`);
  });

  afterAll(async () => {
    await db.close();
  });

  describe('migrations', () => {
    it('creates every table', async () => {
      const rows = await db.query(sql`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' ORDER BY table_name`);
      expect(rows.map((r) => (r as { table_name: string }).table_name)).toEqual([
        'abuse_reports',
        'ai_chat_messages',
        'ai_daily_usage',
        'ai_usage',
        'branch_changes',
        'branches',
        'cell_history',
        'cell_schemas',
        'email_bounces',
        'emails',
        'idempotency_keys',
        'invitations',
        'members',
        'notifications',
        'operations_log',
        'pgmigrations',
        'product_events',
        'public_links',
        'request_log',
        'secrets',
        'security_log',
        'sessions',
        'snapshots',
        'tables',
        'users',
        'value_chunks',
        'webhook_events',
        'webhook_tokens',
        'workbooks',
        'workspaces',
      ]);
    });

    it('has nothing left to apply on a second run', async () => {
      expect(await runMigrations({ databaseUrl: url, log: quietLog })).toEqual([]);
    });

    it('rejects an ID the contracts would reject', async () => {
      await expect(
        db.query(sql`INSERT INTO workspaces (id, name) VALUES (${'bad id!'}, ${'x'})`),
      ).rejects.toThrow(/opaque_id/);
    });

    it('refuses a part that points at a workbook of another workspace', async () => {
      await expect(
        db.query(sql`
          INSERT INTO tables (workspace_id, workbook_id, id, sort_order, name, position, size,
            columns, rows)
          VALUES (${bob.workspaceId}, ${SEED_WORKBOOK.id}, 'evil', 0, 'Evil', '{}', '{}', '[]', '[]')`),
      ).rejects.toThrow(/foreign key/);
    });

    it('keeps a query string out of request_log even if code tried', async () => {
      await expect(
        db.query(sql`
          INSERT INTO request_log (workspace_id, method, host, path)
          VALUES (${aliceWs}, 'GET', 'example.com', '/x?token=abc')`),
      ).rejects.toThrow(/request_log_path_check/);
    });
  });

  describe('seed', () => {
    it('is safe to run again', async () => {
      expect(await seedDatabase(db)).toEqual({
        users: 0,
        workspaces: 0,
        members: 0,
        workbookCreated: false,
      });
    });

    it('replaces the users of a database seeded before their IDs matched the login', async () => {
      const [first, second] = SEED.users;
      await db.query(sql`DELETE FROM users WHERE id IN (${first.id}, ${second.id})`);
      await db.query(sql`
        INSERT INTO users (id, email, display_name) VALUES
          ('seed-user-alice', ${first.email}, 'Alice'), ('seed-user-bob', ${second.email}, 'Bob')`);
      await db.query(sql`
        INSERT INTO members (workspace_id, user_id, role) VALUES
          (${aliceWs}, 'seed-user-alice', 'admin'),
          (${bob.workspaceId}, 'seed-user-bob', 'admin')`);
      expect(await seedDatabase(db)).toEqual({
        users: 2,
        workspaces: 0,
        members: 2,
        workbookCreated: false,
      });
      expect(
        await db.query(sql`
          SELECT u.id, m.workspace_id FROM users u JOIN members m ON m.user_id = u.id
          WHERE u.email IN (${first.email}, ${second.email}) ORDER BY u.email`),
      ).toEqual([
        { id: first.id, workspace_id: aliceWs },
        { id: second.id, workspace_id: bob.workspaceId },
      ]);
    });

    it('stores values in chunks per column, never one row per cell', async () => {
      const [raw] = await db.query(sql`
        SELECT count(*)::int AS chunks FROM value_chunks WHERE workbook_id = ${SEED_WORKBOOK.id}`);
      const cells = SEED_WORKBOOK.tables.reduce((n, t) => n + t.cells.length, 0);
      const columns = SEED_WORKBOOK.tables.reduce((n, t) => n + t.columns.length, 0);
      expect(raw).toEqual({ chunks: columns });
      expect(columns).toBeLessThan(cells);
    });
  });

  describe('workbooks', () => {
    const workbooks = () => createWorkbookRepository(db);

    it('loads the seed workbook for its owner, exactly as it was stored', async () => {
      expect(await workbooks().loadWorkbook(alice, SEED_WORKBOOK.id)).toEqual(
        inStoredOrder(SEED_WORKBOOK),
      );
      expect(await workbooks().loadWorkbook(carol, SEED_WORKBOOK.id)).not.toBeNull();
    });

    it('IDOR: another workspace, or a forged workspace, finds nothing', async () => {
      expect(await workbooks().loadWorkbook(bob, SEED_WORKBOOK.id)).toBeNull();
      expect(await workbooks().loadWorkbook(forged, SEED_WORKBOOK.id)).toBeNull();
      expect(await workbooks().listWorkbooks(bob)).toEqual([]);
      expect(await workbooks().listWorkbooks(forged)).toEqual([]);
      expect((await workbooks().listWorkbooks(alice)).map((w) => w.id)).toContain(SEED_WORKBOOK.id);
    });

    it('stores a new workbook in the actor workspace, whatever the workbook says', async () => {
      const workbook = { ...freshWorkbook(), workspaceId: bob.workspaceId };
      const created = await workbooks().createWorkbook(alice, workbook);
      expect(created.status).toBe('created');
      expect((await workbooks().loadWorkbook(alice, workbook.id))?.workspaceId).toBe(aliceWs);
      expect(await workbooks().loadWorkbook(bob, workbook.id)).toBeNull();
    });

    it('refuses a taken id, and creating as a member, viewer or non-member', async () => {
      expect(await workbooks().createWorkbook(alice, SEED_WORKBOOK)).toEqual({
        status: 'id_taken',
      });
      expect(await workbooks().createWorkbook(dave, freshWorkbook())).toEqual({
        status: 'forbidden',
      });
      expect(await workbooks().createWorkbook(carol, freshWorkbook())).toEqual({
        status: 'forbidden',
      });
      expect(await workbooks().createWorkbook(forged, freshWorkbook())).toEqual({
        status: 'forbidden',
      });
      expect(await workbooks().createWorkbook(demoted, freshWorkbook())).toEqual({
        status: 'forbidden',
      });
    });

    it('saves only the changed parts and bumps the revision', async () => {
      const previous = freshWorkbook();
      await workbooks().createWorkbook(alice, previous);
      const next = { ...withCellValue(previous, 'prices-item-1', text('Tea')), revision: 1 };
      const { db: spy, statements } = recording(db);

      const saved = await createWorkbookRepository(spy).saveWorkbookParts(alice, previous, next);

      // A new workbook has values version 1 (its values are new); a changed value makes it 2.
      expect(saved).toEqual({
        status: 'saved',
        revision: 1,
        valuesVersion: 2,
        written: { header: false, tables: 0, chunks: 1, schemas: 0 },
      });
      const writes = statements.map((s) => /^\s*(\w+ \w+ \w+)/.exec(s.text)?.[1]);
      expect(writes).toEqual([
        'UPDATE workbooks w',
        'INSERT INTO value_chunks',
        'UPDATE workbooks w',
      ]);
      expect(await workbooks().loadWorkbook(alice, next.id)).toEqual(inStoredOrder(next));
    });

    it('keeps the revision for value-only updates when asked to (worker updates)', async () => {
      const previous = freshWorkbook();
      await workbooks().createWorkbook(alice, previous);
      const next = withCellValue(previous, 'order-total-1', {
        type: 'currency',
        amount: '8',
        currency: 'USD',
      });
      expect(await workbooks().saveWorkbookParts(alice, previous, next)).toMatchObject({
        status: 'saved',
        revision: 0,
      });
      expect((await workbooks().loadWorkbook(alice, next.id))?.revision).toBe(0);
    });

    it('writes header, tables, schemas and deletions, and reads them back', async () => {
      const previous = freshWorkbook();
      await workbooks().createWorkbook(alice, previous);
      const settings = {
        paused: false,
        triggerOnDependencyChange: true,
        webhookTrigger: false,
        historyEnabled: true,
      };
      const changed = withCell(
        withCell(previous, 'order-total-1', (c) => ({ ...c, settings })),
        'order-total-4',
        (c) => {
          const rest: Cell = { ...c };
          delete rest.schema;
          return rest;
        },
      );
      const next: Workbook = {
        ...changed,
        name: 'Renamed',
        revision: 1,
        customBlocks: [],
        tables: changed.tables
          .map((t) => (t.id === 'prices' ? { ...t, position: { x: 5, y: 6 } } : t))
          .reverse(),
      };
      const saved = await workbooks().saveWorkbookParts(alice, previous, next);
      // No value changed: the values version stays.
      expect(saved).toEqual({
        status: 'saved',
        revision: 1,
        valuesVersion: 1,
        written: { header: true, tables: 2, chunks: 0, schemas: 2 },
      });
      expect(await workbooks().loadWorkbook(alice, next.id)).toEqual(inStoredOrder(next));

      // next.tables is [order, prices]: drop prices, keep order at sort order 0.
      const oneTable = { ...next, revision: 2, tables: next.tables.slice(0, 1) };
      expect(await workbooks().saveWorkbookParts(alice, next, oneTable)).toMatchObject({
        status: 'saved',
        written: { tables: 1, chunks: 0, schemas: 0 },
      });
      expect(await workbooks().loadWorkbook(alice, next.id)).toEqual(inStoredOrder(oneTable));
      const [left] = await db.query(sql`
        SELECT count(*)::int AS n FROM value_chunks WHERE workbook_id = ${next.id}`);
      expect(left).toEqual({ n: oneTable.tables[0]?.columns.length });
    });

    it('stores a big table in chunks of 1000 rows and rewrites only the touched chunk', async () => {
      const rows = Array.from({ length: 2500 }, (_, i) => ({ id: `r${String(i)}` }));
      const big = Workbook.parse({
        ...freshWorkbook(),
        tables: [
          {
            id: 'big',
            name: 'Big',
            position: { x: 0, y: 0 },
            size: { width: 100, height: 100 },
            columns: [{ id: 'n', name: 'N', type: 'number', width: 80 }],
            rows,
            cells: rows.map((row, i) => ({
              id: `c${String(i)}`,
              rowId: row.id,
              columnId: 'n',
              value: { type: 'number', value: String(i) },
            })),
          },
        ],
      });
      await workbooks().createWorkbook(alice, big);
      const chunks = await db.query(sql`
        SELECT chunk_index, jsonb_array_length(cells) AS n FROM value_chunks
        WHERE workbook_id = ${big.id} ORDER BY chunk_index`);
      expect(chunks).toEqual([
        { chunk_index: 0, n: 1000 },
        { chunk_index: 1, n: 1000 },
        { chunk_index: 2, n: 500 },
      ]);
      const next = { ...withCellValue(big, 'c1500', { type: 'number', value: '-1' }), revision: 1 };
      expect(await workbooks().saveWorkbookParts(alice, big, next)).toMatchObject({
        written: { chunks: 1 },
      });
      expect(await workbooks().loadWorkbook(alice, big.id)).toEqual(next);
    });

    it('refuses a save based on an old revision (optimistic concurrency)', async () => {
      const base = freshWorkbook();
      await workbooks().createWorkbook(alice, base);
      const first = { ...withCellValue(base, 'prices-item-1', text('First')), revision: 1 };
      const second = { ...withCellValue(base, 'prices-item-1', text('Second')), revision: 1 };
      expect((await workbooks().saveWorkbookParts(alice, base, first)).status).toBe('saved');
      expect(await workbooks().saveWorkbookParts(alice, base, second)).toEqual({
        status: 'conflict',
        revision: 1,
      });
      expect(await workbooks().loadWorkbook(alice, base.id)).toEqual(inStoredOrder(first));
    });

    it('IDOR: another workspace cannot save over a workbook, and nothing changes', async () => {
      const base = freshWorkbook();
      await workbooks().createWorkbook(alice, base);
      const attack = { ...withCellValue(base, 'prices-item-1', text('Hacked')), revision: 1 };
      expect(await workbooks().saveWorkbookParts(bob, base, attack)).toEqual({
        status: 'not_found',
      });
      expect(await workbooks().saveWorkbookParts(forged, base, attack)).toEqual({
        status: 'not_found',
      });
      expect(await workbooks().saveWorkbookParts(demoted, base, attack)).toEqual({
        status: 'forbidden',
      });
      expect(await workbooks().saveWorkbookParts(carol, base, attack)).toEqual({
        status: 'forbidden',
      });
      expect(await workbooks().loadWorkbook(alice, base.id)).toEqual(inStoredOrder(base));
    });

    it('soft delete hides the workbook from list, load and save, and keeps its rows', async () => {
      const base = freshWorkbook();
      await workbooks().createWorkbook(alice, base);
      expect(await workbooks().deleteWorkbook(alice, base.id)).toEqual({ status: 'deleted' });

      expect(await workbooks().loadWorkbook(alice, base.id)).toBeNull();
      expect((await workbooks().listWorkbooks(alice)).map((w) => w.id)).not.toContain(base.id);
      const next = { ...withCellValue(base, 'prices-item-1', text('Late')), revision: 1 };
      expect(await workbooks().saveWorkbookParts(alice, base, next)).toEqual({
        status: 'not_found',
      });
      expect(await workbooks().deleteWorkbook(alice, base.id)).toEqual({ status: 'not_found' });

      const [row] = await db.query(sql`
        SELECT deleted_by, deleted_at IS NOT NULL AS deleted,
          (SELECT count(*)::int FROM value_chunks v WHERE v.workbook_id = w.id) AS chunks
        FROM workbooks w WHERE w.id = ${base.id}`);
      expect(row).toMatchObject({ deleted_by: alice.userId, deleted: true });
      expect((row as { chunks: number }).chunks).toBeGreaterThan(0);
    });

    it('IDOR: only an admin of the workspace can delete; nothing changes otherwise', async () => {
      const base = freshWorkbook();
      await workbooks().createWorkbook(alice, base);
      expect(await workbooks().deleteWorkbook(bob, base.id)).toEqual({ status: 'not_found' });
      expect(await workbooks().deleteWorkbook(forged, base.id)).toEqual({ status: 'not_found' });
      expect(await workbooks().deleteWorkbook(demoted, base.id)).toEqual({ status: 'forbidden' });
      expect(await workbooks().deleteWorkbook(carol, base.id)).toEqual({ status: 'forbidden' });
      expect(await workbooks().deleteWorkbook(dave, base.id)).toEqual({ status: 'forbidden' });
      expect(await workbooks().loadWorkbook(alice, base.id)).toEqual(inStoredOrder(base));
    });
  });

  describe('values version, run state and the worker', () => {
    const workbooks = () => createWorkbookRepository(db);
    const worker = () => createWorkerRepository(db);
    const order = TableId.parse('order');
    const amount = (value: string): CellValue => ({
      type: 'currency',
      amount: value,
      currency: 'USD',
    });
    const settings = {
      paused: false,
      triggerOnDependencyChange: true,
      webhookTrigger: false,
      historyEnabled: true,
    };
    const run = (cellId: string, sourceFailed: boolean, at: Date, errors: string[] = []) => ({
      tableId: order,
      cellId: CellId.parse(cellId),
      errors: sourceFailed && errors.length === 0 ? ['UPSTREAM_STATUS'] : errors,
      run: { at, sourceFailed },
    });

    it('starts at values version 1 and reports every live cell after version 0', async () => {
      const base = freshWorkbook();
      await workbooks().createWorkbook(alice, base);
      expect((await workbooks().loadWorkbookState(alice, base.id))?.valuesVersion).toBe(1);
      const all = await workbooks().loadWorkbookValues(carol, base.id, 0);
      expect(all?.valuesVersion).toBe(1);
      expect(all?.revision).toBe(0);
      expect(all?.cells.map((c) => c.cellId)).toEqual([
        'order-total-1',
        'order-total-2',
        'order-total-3',
        'order-total-4',
      ]);
      expect(all?.cells[0]).toMatchObject({ errors: [], unavailableSince: null });
      expect(await workbooks().loadWorkbookValues(alice, base.id, 1)).toEqual({
        valuesVersion: 1,
        revision: 0,
        cells: [],
      });
    });

    it('IDOR: another workspace or a forged one reads no values', async () => {
      expect(await workbooks().loadWorkbookValues(bob, SEED_WORKBOOK.id, 0)).toBeNull();
      expect(await workbooks().loadWorkbookValues(forged, SEED_WORKBOOK.id, 0)).toBeNull();
      expect(await workbooks().loadWorkbookState(forged, SEED_WORKBOOK.id)).toBeNull();
    });

    it('a worker write keeps the revision, bumps the values version and reports changes', async () => {
      const base = freshWorkbook();
      await workbooks().createWorkbook(alice, base);
      const next = withCellValue(base, 'order-total-1', amount('42'));
      const at = new Date('2026-12-25T10:00:00.000Z');
      expect(
        await workbooks().saveWorkbookParts(alice, base, next, {
          valuesVersion: 1,
          cells: [run('order-total-1', false, at), run('order-total-2', true, at)],
        }),
      ).toMatchObject({ status: 'saved', revision: 0, valuesVersion: 2 });
      const changed = await workbooks().loadWorkbookValues(alice, base.id, 1);
      expect(changed?.cells).toEqual([
        { cellId: 'order-total-1', value: amount('42'), errors: [], unavailableSince: null },
        {
          cellId: 'order-total-2',
          value: base.tables.flatMap((t) => t.cells).find((c) => c.id === 'order-total-2')?.value,
          errors: ['UPSTREAM_STATUS'],
          unavailableSince: null,
        },
      ]);
      // Values written meanwhile refuse a save based on the older values version.
      expect(
        await workbooks().saveWorkbookParts(
          alice,
          next,
          { ...next, revision: 1 },
          {
            valuesVersion: 1,
          },
        ),
      ).toEqual({ status: 'values_changed', valuesVersion: 2 });
      // The revision still wins: a save based on another revision is a conflict.
      expect(
        await workbooks().saveWorkbookParts(
          alice,
          { ...next, revision: 5 },
          { ...next, revision: 6 },
          {
            valuesVersion: 2,
          },
        ),
      ).toEqual({ status: 'conflict', revision: 0 });
    });

    it('marks a source unavailable after 3 failed runs in a row, and a good run clears it', async () => {
      const base = freshWorkbook();
      await workbooks().createWorkbook(alice, base);
      const first = new Date('2026-12-25T10:00:00.000Z');
      const save = async (sourceFailed: boolean, minute: number) => {
        const at = new Date(first.getTime() + minute * 60_000);
        const saved = await workbooks().saveWorkbookParts(alice, base, base, {
          cells: [run('order-total-3', sourceFailed, at)],
        });
        return saved.status === 'saved' ? saved.valuesVersion : -1;
      };
      expect(await save(true, 0)).toBe(2); // errors appear
      expect(await save(true, 1)).toBe(2); // same errors, still available: nothing to report
      expect(await save(true, 2)).toBe(3); // third failure: unavailable since the first
      const failing = await workbooks().loadWorkbookValues(alice, base.id, 2);
      expect(failing?.cells).toEqual([
        expect.objectContaining({
          cellId: 'order-total-3',
          errors: ['UPSTREAM_STATUS'],
          unavailableSince: first.toISOString(),
        }),
      ]);
      expect(await save(false, 3)).toBe(4);
      const recovered = await workbooks().loadWorkbookValues(alice, base.id, 3);
      expect(recovered?.cells).toEqual([
        expect.objectContaining({ cellId: 'order-total-3', errors: [], unavailableSince: null }),
      ]);
    });

    it('writes history for changed values of cells with historyEnabled only', async () => {
      const base = withCell(freshWorkbook(), 'order-total-1', (c) => ({ ...c, settings }));
      await workbooks().createWorkbook(alice, base);
      const address = {
        workbookId: base.id,
        tableId: order,
        cellId: CellId.parse('order-total-1'),
      };
      const entries = () => createCellHistoryRepository(db).listCellHistory(alice, address);
      expect(await entries()).toEqual([]); // a new cell is no change
      const next = withCellValue(
        withCellValue(base, 'order-total-1', amount('70')),
        'order-total-2',
        amount('8'),
      );
      await workbooks().saveWorkbookParts(alice, base, next);
      await workbooks().saveWorkbookParts(alice, next, next);
      expect((await entries()).map((e) => e.value)).toEqual([amount('70')]);
      const [other] = await db.query(sql`
        SELECT count(*)::int AS n FROM cell_history
        WHERE workbook_id = ${base.id} AND cell_id = 'order-total-2'`);
      expect(other).toEqual({ n: 0 });
    });

    it('lists cells with a schedule or a requested run, not paused, not deleted', async () => {
      const scheduled = { ...settings, schedule: { type: 'interval' as const, seconds: 60 } };
      const base = withCell(
        withCell(freshWorkbook(), 'order-total-1', (c) => ({ ...c, settings: scheduled })),
        'order-total-2',
        (c) => ({ ...c, settings: { ...scheduled, paused: true } }),
      );
      await workbooks().createWorkbook(alice, base, [
        { tableId: order, cellId: CellId.parse('order-total-3'), errors: [], requestRun: true },
      ]);
      const listed = async () => {
        const cells = [];
        let cursor = null;
        for (;;) {
          const page = await worker().listRunnableCells(2, cursor);
          cells.push(...page);
          const last = page.at(-1);
          if (last === undefined) break;
          cursor = last;
        }
        return cells.filter((c) => c.workbookId === base.id);
      };
      const found = await listed();
      expect(found.map((c) => c.cellId)).toEqual(['order-total-1', 'order-total-3']);
      expect(found[0]).toMatchObject({
        workspaceId: aliceWs,
        tableId: order,
        settings: scheduled,
        lastRunAt: null,
        runRequestedAt: null,
        revision: 0,
      });
      expect(found[1]?.runRequestedAt).toBeInstanceOf(Date);
      expect(found[1]?.failureCount).toBe(0);

      // A new request moves the request time to the latest one (the settle time counts from it).
      const firstRequest = found[1]?.runRequestedAt?.getTime() ?? 0;
      await new Promise((resolve) => setTimeout(resolve, 20));
      await workbooks().saveWorkbookParts(alice, base, base, {
        cells: [{ tableId: order, cellId: CellId.parse('order-total-3'), requestRun: true }],
      });
      const requested = (await listed())[1]?.runRequestedAt?.getTime() ?? 0;
      expect(requested).toBeGreaterThan(firstRequest);

      // A run clears the request; a failed source keeps the cell listed for its retry.
      const at = new Date('2026-12-25T11:00:00.000Z');
      await workbooks().saveWorkbookParts(alice, base, base, {
        cells: [run('order-total-3', true, at)],
      });
      expect((await listed())[1]).toMatchObject({
        cellId: 'order-total-3',
        runRequestedAt: null,
        failureCount: 1,
        lastRunAt: at,
      });
      await workbooks().saveWorkbookParts(alice, base, base, {
        cells: [run('order-total-3', false, new Date(at.getTime() + 60_000))],
      });
      expect((await listed()).map((c) => c.cellId)).toEqual(['order-total-1']);

      await workbooks().deleteWorkbook(alice, base.id);
      expect(await listed()).toEqual([]);
    });

    it('acts as the earliest unblocked admin of a workspace', async () => {
      expect(await worker().actorForWorkspace(aliceWs)).toEqual(alice);
      expect(await worker().actorForWorkspace(bob.workspaceId)).toEqual(bob);
      expect(await worker().actorForWorkspace(WorkspaceId.parse('test-no-such-ws'))).toBeNull();
    });

    it('deletes request_log rows after 30 days and security_log rows after 365 days', async () => {
      const now = new Date('2026-12-25T03:00:00.000Z');
      const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
      await db.query(sql`
        INSERT INTO request_log (workspace_id, method, host, path, created_at) VALUES
          (${aliceWs}, 'GET', 'old.example', '/x', ${daysAgo(31)}),
          (${aliceWs}, 'GET', 'new.example', '/x', ${daysAgo(29)})`);
      await db.query(sql`
        INSERT INTO security_log (workspace_id, event, created_at) VALUES
          (${aliceWs}, 'test.old', ${daysAgo(366)}),
          (${aliceWs}, 'test.new', ${daysAgo(364)})`);
      const deleted = await worker().deleteExpiredLogs(now);
      expect(deleted.requestLog).toBeGreaterThanOrEqual(1);
      expect(deleted.securityLog).toBeGreaterThanOrEqual(1);
      const hosts = await db.query(sql`SELECT host FROM request_log WHERE host LIKE '%.example'`);
      expect(hosts.map((r) => (r as { host: string }).host)).toContain('new.example');
      expect(hosts.map((r) => (r as { host: string }).host)).not.toContain('old.example');
      const events = await db.query(sql`SELECT event FROM security_log WHERE event LIKE 'test.%'`);
      expect(events.map((r) => (r as { event: string }).event)).toEqual(['test.new']);
    });
  });

  describe('webhook tokens and deliveries', () => {
    const workbooks = () => createWorkbookRepository(db);
    const webhooks = () => createWebhookRepository(db);
    const delivery = () => createWebhookDeliveryRepository(db);
    const live = CellId.parse('order-total-1');
    const allowing = {
      paused: false,
      triggerOnDependencyChange: true,
      webhookTrigger: true,
      historyEnabled: false,
    };
    let hashes = 0;
    /** A new 64-hex-digit token hash. */
    const nextHash = () => {
      hashes += 1;
      return createHash('sha256')
        .update(`test-webhook-${String(hashes)}`)
        .digest('hex');
    };
    /** A fresh workbook whose order-total-1 allows webhook runs (or not), stored for Alice. */
    const stored = async (webhookTrigger = true) => {
      const base = withCell(freshWorkbook(), live, (c) => ({
        ...c,
        settings: { ...allowing, webhookTrigger },
      }));
      await workbooks().createWorkbook(alice, base);
      return base;
    };
    const create = async (workbookId: WorkbookId, who: Actor = alice, cellId = live) => {
      const tokenHash = nextHash();
      const result = await webhooks().createWebhookToken(who, {
        id: WebhookId.parse(`test-wh-${String(hashes)}`),
        workbookId,
        cellId,
        tokenHash,
      });
      return { result, tokenHash };
    };
    const requestedAt = async (workbookId: WorkbookId): Promise<Date | null> => {
      const [row] = await db.query(sql`
        SELECT run_requested_at FROM cell_schemas
        WHERE workbook_id = ${workbookId} AND cell_id = ${live}`);
      return (row as { run_requested_at: Date | null } | undefined)?.run_requested_at ?? null;
    };

    it('creates, lists and revokes tokens of a live cell; a retry finds the same token', async () => {
      const base = await stored();
      const { result } = await create(base.id);
      if (result.status !== 'created') throw new Error(`expected created, got ${result.status}`);
      expect(result.webhook).toMatchObject({
        workbookId: base.id,
        tableId: 'order',
        cellId: live,
        lastUsedAt: null,
        revokedAt: null,
      });
      const [row] = await db.query(sql`
        SELECT token_hash, created_by FROM webhook_tokens WHERE id = ${result.webhook.id}`);
      expect(row).toMatchObject({ created_by: alice.userId });
      // A retry with the same id changes nothing, whatever hash it brings.
      const retry = await webhooks().createWebhookToken(alice, {
        id: result.webhook.id,
        workbookId: base.id,
        cellId: live,
        tokenHash: nextHash(),
      });
      expect(retry).toEqual({ status: 'id_taken', webhook: result.webhook });
      expect(await webhooks().listWebhookTokens(carol, base.id, live)).toEqual([result.webhook]);

      const revoked = await webhooks().revokeWebhookToken(alice, base.id, live, result.webhook.id);
      expect(revoked).toMatchObject({ status: 'revoked', webhook: { id: result.webhook.id } });
      expect(await webhooks().listWebhookTokens(alice, base.id, live)).toEqual([]);
      // Revoking again is no error.
      expect(
        (await webhooks().revokeWebhookToken(alice, base.id, live, result.webhook.id)).status,
      ).toBe('revoked');
    });

    it(`allows ${String(maxWebhookTokensPerCell)} active tokens per cell, and only on live cells`, async () => {
      const base = await stored();
      const made = [];
      for (let i = 0; i < maxWebhookTokensPerCell; i += 1)
        made.push((await create(base.id)).result);
      expect(made.every((r) => r.status === 'created')).toBe(true);
      expect((await create(base.id)).result).toEqual({ status: 'too_many' });
      const first = made[0];
      if (first?.status !== 'created') throw new Error('expected created');
      await webhooks().revokeWebhookToken(alice, base.id, live, first.webhook.id);
      expect((await create(base.id)).result.status).toBe('created');
      // order-quantity-1 has no schema; a missing workbook neither.
      expect((await create(base.id, alice, CellId.parse('order-quantity-1'))).result).toEqual({
        status: 'not_found',
      });
      expect((await create(WorkbookId.parse('test-no-such-wb'))).result).toEqual({
        status: 'not_found',
      });
    });

    it('IDOR: other workspaces, forged sessions, members and viewers cannot manage tokens', async () => {
      const base = await stored();
      const { result } = await create(base.id);
      if (result.status !== 'created') throw new Error('expected created');
      const id = result.webhook.id;
      for (const who of [forged, demoted]) {
        expect((await create(base.id, who)).result.status).toMatch(/^(not_found|forbidden)$/);
        expect(await webhooks().revokeWebhookToken(who, base.id, live, id)).toEqual({
          status: 'not_found',
        });
      }
      expect(await webhooks().listWebhookTokens(forged, base.id, live)).toEqual([]);
      // Bob's own workspace has no such workbook.
      expect(await webhooks().listWebhookTokens(bob, base.id, live)).toEqual([]);
      expect(await webhooks().revokeWebhookToken(bob, base.id, live, id)).toEqual({
        status: 'not_found',
      });
      expect((await create(base.id, bob)).result).toEqual({ status: 'not_found' });
      expect(await webhooks().listWebhookTokens(alice, base.id, live)).toHaveLength(1);
    });

    it('requests a run once per event key within 24 hours', async () => {
      const base = await stored();
      const { result, tokenHash } = await create(base.id);
      if (result.status !== 'created') throw new Error('expected created');
      const at = new Date('2026-12-26T10:00:00.000Z');
      expect(await requestedAt(base.id)).toBeNull();
      expect(await delivery().deliverWebhook(tokenHash, 'evt-1', at)).toEqual({ status: 'queued' });
      expect(await requestedAt(base.id)).toEqual(at);
      const later = new Date(at.getTime() + 23 * 3_600_000);
      expect(await delivery().deliverWebhook(tokenHash, 'evt-1', later)).toEqual({
        status: 'duplicate',
      });
      expect(await requestedAt(base.id)).toEqual(at);
      expect(await delivery().deliverWebhook(tokenHash, 'evt-2', later)).toEqual({
        status: 'queued',
      });
      const dayLater = new Date(at.getTime() + 24 * 3_600_000);
      expect(await delivery().deliverWebhook(tokenHash, 'evt-1', dayLater)).toEqual({
        status: 'queued',
      });
      const [token] = await webhooks().listWebhookTokens(alice, base.id, live);
      expect(token?.lastUsedAt).toEqual(dayLater);

      // The worker's clean-up forgets keys older than 24 hours.
      const deleted = await createWorkerRepository(db).deleteExpiredLogs(
        new Date(dayLater.getTime() + 24 * 3_600_000 + 1),
      );
      expect(deleted.webhookEvents).toBeGreaterThanOrEqual(2);
      const [left] = await db.query(sql`
        SELECT count(*)::int AS n FROM webhook_events WHERE token_id = ${result.webhook.id}`);
      expect(left).toEqual({ n: 0 });
    });

    it('refuses revoked and unknown tokens, deleted workbooks and cells without webhook runs', async () => {
      const at = new Date('2026-12-26T10:00:00.000Z');
      expect(await delivery().deliverWebhook(nextHash(), 'evt', at)).toEqual({
        status: 'not_found',
      });

      const off = await stored(false);
      const offToken = await create(off.id);
      expect(await delivery().deliverWebhook(offToken.tokenHash, 'evt', at)).toEqual({
        status: 'trigger_off',
      });
      expect(await requestedAt(off.id)).toBeNull();

      const base = await stored();
      const { result, tokenHash } = await create(base.id);
      if (result.status !== 'created') throw new Error('expected created');
      await webhooks().revokeWebhookToken(alice, base.id, live, result.webhook.id);
      expect(await delivery().deliverWebhook(tokenHash, 'evt', at)).toEqual({
        status: 'not_found',
      });

      const gone = await stored();
      const goneToken = await create(gone.id);
      await workbooks().deleteWorkbook(alice, gone.id);
      expect(await delivery().deliverWebhook(goneToken.tokenHash, 'evt', at)).toEqual({
        status: 'not_found',
      });
      expect(await webhooks().listWebhookTokens(alice, gone.id, live)).toEqual([]);
    });
  });

  describe('notifications and emails', () => {
    const mailWs = WorkspaceId.parse('test-mail-ws');
    const admin: Actor = {
      userId: UserId.parse('test-mail-admin'),
      workspaceId: mailWs,
      role: 'admin',
    };
    /** A member with a confirmed address. */
    const ann: Actor = {
      userId: UserId.parse('test-mail-ann'),
      workspaceId: mailWs,
      role: 'member',
    };
    /** A member whose address is not confirmed. */
    const ben: Actor = {
      userId: UserId.parse('test-mail-ben'),
      workspaceId: mailWs,
      role: 'viewer',
    };
    const delivery = () => createNotificationDeliveryRepository(db);
    const notifications = () => createNotificationRepository(db);
    const workbooks = () => createWorkbookRepository(db);
    const cell = CellId.parse('order-total-1');
    const otherCell = CellId.parse('order-total-2');
    const minutes = (at: Date, n: number) => new Date(at.getTime() + n * 60_000);

    let clock = Date.parse('2027-01-01T00:00:00.000Z');
    /** A time two days after the last one, so the windows and caps of tests never meet. */
    const nextTime = () => {
      clock += 2 * 86_400_000;
      return new Date(clock);
    };
    const ask = (
      recipients: readonly string[],
      message = 'Stock is low',
      channel: NotifyRequestInput['channel'] = 'email',
      emailAllowed = true,
    ): NotifyRequestInput => ({ channel, message, recipients, emailAllowed });
    const stored = async () => {
      const workbook = freshWorkbook();
      expect((await workbooks().createWorkbook(admin, workbook)).status).toBe('created');
      return workbook;
    };
    const record = (
      workbookId: WorkbookId,
      at: Date,
      requests: readonly NotifyRequestInput[],
      cellId: CellId = cell,
    ) => delivery().recordNotifications({ workspaceId: mailWs, workbookId, cellId, at, requests });
    let tokens = 0;
    const tokenHash = () => {
      tokens += 1;
      return createHash('sha256')
        .update(`test-unsubscribe-${String(tokens)}`)
        .digest('hex');
    };
    /** Sends every due email, as the worker does, and returns them. */
    const sendAll = async (at: Date) => {
      const sent = [];
      for (;;) {
        const email = await delivery().claimNextEmail(at, tokenHash());
        if (email === null) return sent;
        sent.push(email);
        await delivery().markEmailSent(email.workspaceId, email.id, `test-msg-${email.id}`, at);
      }
    };
    const emailRows = async (workbookId: WorkbookId) =>
      db.query(sql`
        SELECT e.user_id, e.status, e.attempts, e.error_code FROM emails e
        JOIN notifications n ON n.workspace_id = e.workspace_id AND n.id = e.notification_id
        WHERE n.workbook_id = ${workbookId} ORDER BY e.user_id`);
    const recorded = (created: number, emails: number, skipped: Record<string, number> = {}) => ({
      status: 'recorded',
      created,
      emails,
      skipped: { notMember: 0, duplicate: 0, userCap: 0, workspaceCap: 0, ...skipped },
    });

    beforeAll(async () => {
      await db.query(sql`
        INSERT INTO users (id, email, display_name, email_confirmed_at) VALUES
          (${admin.userId}, 'mail-admin@example.com', 'Mail admin', now()),
          (${ann.userId}, 'mail-ann@example.com', 'Ann', now()),
          (${ben.userId}, 'mail-ben@example.com', 'Ben', NULL)`);
      await db.query(sql`INSERT INTO workspaces (id, name) VALUES (${mailWs}, 'Mail')`);
      await db.query(sql`
        INSERT INTO members (workspace_id, user_id, role) VALUES
          (${mailWs}, ${admin.userId}, 'admin'), (${mailWs}, ${ann.userId}, 'member'),
          (${mailWs}, ${ben.userId}, 'viewer')`);
    });

    it('notifies members only, and emails only confirmed addresses', async () => {
      const base = await stored();
      const at = nextTime();
      // Bob is a member of another workspace; the stranger of none.
      const result = await record(base.id, at, [
        ask([ann.userId, ben.userId, admin.userId, bob.userId, 'test-stranger', ann.userId]),
      ]);
      expect(result).toEqual(recorded(3, 2, { notMember: 2 }));
      expect(await emailRows(base.id)).toEqual([
        { user_id: admin.userId, status: 'pending', attempts: 0, error_code: null },
        { user_id: ann.userId, status: 'pending', attempts: 0, error_code: null },
      ]);
      const page = await notifications().listNotifications(ben);
      expect(page.unread).toBe(1);
      expect(page.notifications).toEqual([
        {
          id: expect.any(String) as unknown,
          workbookId: base.id,
          cellId: cell,
          message: 'Stock is low',
          email: false,
          createdAt: at,
          readAt: null,
        },
      ]);
      expect((await notifications().listNotifications(ann)).notifications[0]?.email).toBe(true);
      const [stranger] = await db.query(sql`
        SELECT count(*)::int AS n FROM notifications WHERE user_id IN ('test-stranger', ${bob.userId})`);
      expect(stranger).toEqual({ n: 0 });

      const sent = await sendAll(at);
      // Emails of the same moment go in any order.
      const byAddress = [...sent].sort((x, y) => x.address.localeCompare(y.address));
      expect(byAddress.map((e) => [e.address, e.locale, e.message, e.attempts])).toEqual([
        ['mail-admin@example.com', 'en', 'Stock is low', 1],
        ['mail-ann@example.com', 'en', 'Stock is low', 1],
      ]);
      expect((await emailRows(base.id)).map((r) => (r as { status: string }).status)).toEqual([
        'sent',
        'sent',
      ]);
    });

    it('makes no email for the inApp channel or a message the worker may not email', async () => {
      const base = await stored();
      const result = await record(base.id, nextTime(), [
        ask([ann.userId], 'In the app', 'inApp'),
        ask([admin.userId], 'See https://example.com', 'email', false),
      ]);
      expect(result).toEqual(recorded(2, 0));
      expect(await emailRows(base.id)).toEqual([]);
    });

    it(`waits ${String(notifyCellCooldownSeconds)} seconds per cell and drops repeats within the window`, async () => {
      const base = await stored();
      const at = nextTime();
      const inApp = (message: string) => ask([ann.userId], message, 'inApp');
      expect(await record(base.id, at, [inApp('A'), inApp('A')])).toEqual(
        recorded(1, 0, { duplicate: 1 }),
      );
      expect(await record(base.id, minutes(at, 1), [inApp('B')])).toEqual({ status: 'cooldown' });
      // Another cell has its own cooldown.
      expect(await record(base.id, minutes(at, 1), [inApp('A')], otherCell)).toEqual(
        recorded(1, 0),
      );
      const after = new Date(at.getTime() + notifyCellCooldownSeconds * 1000 + 1000);
      expect(await record(base.id, after, [inApp('A')])).toEqual(recorded(0, 0, { duplicate: 1 }));
      expect(await record(base.id, minutes(after, 6), [inApp('B')])).toEqual(recorded(1, 0));
      expect(await record(base.id, minutes(at, 61), [inApp('A')])).toEqual(recorded(1, 0));
      expect(await record(WorkbookId.parse('test-no-such-wb'), at, [inApp('A')])).toEqual({
        status: 'gone',
      });
    });

    it('caps notifications per member and per workspace each hour', async () => {
      const base = await stored();
      const at = nextTime();
      // Earlier notifications of another cell, half an hour ago.
      const fill = (userId: UserId, count: number) =>
        db.query(sql`
          INSERT INTO notifications (workspace_id, id, user_id, workbook_id, cell_id, message,
            message_hash, email, created_at)
          SELECT ${mailWs}, 'test-fill-' || ${userId} || '-' || g, ${userId}, ${base.id},
            ${otherCell}, 'Earlier', encode(sha256(g::text::bytea), 'hex'), false,
            ${minutes(at, -30)}
          FROM generate_series(1, ${count}::int) g`);
      await fill(ann.userId, notificationsPerUserPerHour);
      expect(
        await record(base.id, at, [ask([ann.userId, admin.userId], 'Capped', 'inApp')]),
      ).toEqual(recorded(1, 0, { userCap: 1 }));
      await fill(ben.userId, notificationsPerWorkspacePerHour - notificationsPerUserPerHour - 1);
      expect(
        await record(base.id, minutes(at, 10), [ask([admin.userId], 'Full', 'inApp')]),
      ).toEqual(recorded(0, 0, { workspaceCap: 1 }));
      // An hour later the earlier ones no longer count.
      expect(await record(base.id, minutes(at, 31), [ask([ann.userId], 'Later', 'inApp')])).toEqual(
        recorded(1, 0),
      );
    });

    it(`sends at most ${String(emailsPerWorkspacePerDay)} emails per workspace a day`, async () => {
      const base = await stored();
      const at = nextTime();
      expect(await record(base.id, at, [ask([ben.userId], 'First', 'inApp')])).toEqual(
        recorded(1, 0),
      );
      const [first] = await db.query(sql`
        SELECT id FROM notifications WHERE workbook_id = ${base.id}`);
      await db.query(sql`
        INSERT INTO emails (workspace_id, id, notification_id, user_id, status, created_at)
        SELECT ${mailWs}, 'test-cap-' || g, ${(first as { id: string }).id}, ${ben.userId}, 'failed',
          ${minutes(at, -60)}
        FROM generate_series(1, ${emailsPerWorkspacePerDay}::int) g`);
      expect(await record(base.id, minutes(at, 10), [ask([ann.userId], 'Over the cap')])).toEqual(
        recorded(1, 0),
      );
      expect(
        await record(base.id, minutes(at, 24 * 60), [ask([ann.userId], 'Next day')], otherCell),
      ).toEqual(recorded(1, 1));
      expect(await sendAll(minutes(at, 24 * 60))).toHaveLength(1);
    });

    it('emails no member who turned emails off, and nobody while the workspace is paused', async () => {
      const base = await stored();
      const at = nextTime();
      expect(await notifications().setEmailSettings(ann, { enabled: false, locale: 'ru' })).toEqual(
        { enabled: false, locale: 'ru', addressConfirmed: true, paused: false },
      );
      expect(await record(base.id, at, [ask([ann.userId, admin.userId])])).toEqual(recorded(2, 1));
      expect((await emailRows(base.id)).map((r) => (r as { user_id: string }).user_id)).toEqual([
        admin.userId,
      ]);
      await notifications().setEmailSettings(ann, { enabled: true, locale: 'es' });

      await db.query(sql`UPDATE workspaces SET emails_paused_at = now() WHERE id = ${mailWs}`);
      expect((await notifications().getEmailSettings(ann))?.paused).toBe(true);
      expect(await record(base.id, minutes(at, 10), [ask([ann.userId], 'Paused')])).toEqual(
        recorded(1, 0),
      );
      // An email queued before the pause is not sent either.
      expect(await sendAll(minutes(at, 10))).toEqual([]);
      expect((await emailRows(base.id))[0]).toMatchObject({
        status: 'failed',
        error_code: 'notAllowed',
      });
      await db.query(sql`UPDATE workspaces SET emails_paused_at = NULL WHERE id = ${mailWs}`);

      expect(await record(base.id, minutes(at, 20), [ask([ann.userId], 'Again')])).toEqual(
        recorded(1, 1),
      );
      const [email] = await sendAll(minutes(at, 20));
      expect(email).toMatchObject({ address: 'mail-ann@example.com', locale: 'es' });
    });

    it(`retries a failed email up to ${String(maxEmailSendAttempts)} attempts, a minute apart`, async () => {
      const base = await stored();
      const at = nextTime();
      await record(base.id, at, [ask([ann.userId], 'Retry me')]);
      const first = await delivery().claimNextEmail(at, tokenHash());
      if (first === null) throw new Error('expected an email');
      expect(first.attempts).toBe(1);
      expect(await delivery().markEmailFailed(mailWs, first.id, 'timeout', true)).toBe('retry');
      expect(await delivery().claimNextEmail(minutes(at, 0.5), tokenHash())).toBeNull();
      const second = await delivery().claimNextEmail(minutes(at, 1), tokenHash());
      expect(second).toMatchObject({ id: first.id, attempts: 2 });
      expect(await delivery().markEmailFailed(mailWs, first.id, 'timeout', true)).toBe('retry');
      const third = await delivery().claimNextEmail(minutes(at, 2), tokenHash());
      expect(third).toMatchObject({ id: first.id, attempts: maxEmailSendAttempts });
      expect(await delivery().markEmailFailed(mailWs, first.id, 'timeout', true)).toBe('failed');
      expect(await delivery().claimNextEmail(minutes(at, 3), tokenHash())).toBeNull();
      expect(await emailRows(base.id)).toEqual([
        { user_id: ann.userId, status: 'failed', attempts: 3, error_code: 'timeout' },
      ]);

      // A failure that is not worth retrying ends at once.
      await record(base.id, minutes(at, 10), [ask([admin.userId], 'Inactive')]);
      const inactive = await delivery().claimNextEmail(minutes(at, 10), tokenHash());
      if (inactive === null) throw new Error('expected an email');
      expect(await delivery().markEmailFailed(mailWs, inactive.id, 'rejected', false)).toBe(
        'failed',
      );
      await expect(delivery().claimNextEmail(at, 'not-a-hash')).rejects.toThrow(TypeError);
    });

    it('unsubscribes the member with the token of an email they got', async () => {
      const base = await stored();
      const at = nextTime();
      await record(base.id, at, [ask([ann.userId], 'Unsubscribe me')]);
      const hash = tokenHash();
      const email = await delivery().claimNextEmail(at, hash);
      if (email === null) throw new Error('expected an email');
      await delivery().markEmailSent(mailWs, email.id, `test-msg-${email.id}`, at);
      const unsubscribe = createEmailUnsubscribeRepository(db);
      expect(await unsubscribe.unsubscribeEmail(hash)).toEqual({ status: 'unsubscribed' });
      expect(await unsubscribe.unsubscribeEmail(hash)).toEqual({ status: 'unsubscribed' });
      expect((await notifications().getEmailSettings(ann))?.enabled).toBe(false);
      // Only that member, only that workspace.
      expect((await notifications().getEmailSettings(admin))?.enabled).toBe(true);
      expect((await notifications().getEmailSettings(alice))?.enabled).toBe(true);
      expect(await unsubscribe.unsubscribeEmail(tokenHash())).toEqual({ status: 'not_found' });
      expect(await unsubscribe.unsubscribeEmail('not-a-hash')).toEqual({ status: 'not_found' });
      await notifications().setEmailSettings(ann, { enabled: true, locale: 'en' });
    });

    it('lists and marks read only the member’s own notifications (IDOR)', async () => {
      const base = await stored();
      const at = nextTime();
      await record(base.id, at, [ask([ann.userId, admin.userId], 'One', 'inApp')]);
      await record(base.id, minutes(at, 10), [ask([ann.userId], 'Two', 'inApp')]);
      await record(base.id, minutes(at, 20), [ask([ann.userId], 'Three', 'inApp')]);
      const page = await notifications().listNotifications(ann);
      expect(page.notifications.slice(0, 3).map((n) => n.message)).toEqual(['Three', 'Two', 'One']);
      expect((await notifications().listNotifications(ann, 1)).notifications).toHaveLength(1);
      const unread = page.unread;
      const newest = page.notifications[0];
      if (newest === undefined) throw new Error('expected a notification');

      // Another member, an outsider claiming the workspace, and the same user in another
      // workspace can neither see nor mark Ann's notification.
      const outsiders: Actor[] = [
        admin,
        { ...bob, workspaceId: mailWs },
        { ...ann, workspaceId: aliceWs },
      ];
      for (const who of outsiders) {
        expect(await notifications().markNotificationRead(who, newest.id)).toEqual({
          status: 'not_found',
        });
        const theirs = await notifications().listNotifications(who);
        expect(theirs.notifications.map((n) => n.id)).not.toContain(newest.id);
      }
      expect(await notifications().listNotifications({ ...bob, workspaceId: mailWs })).toEqual({
        notifications: [],
        unread: 0,
      });
      expect(await notifications().getEmailSettings({ ...bob, workspaceId: mailWs })).toBeNull();
      expect(
        await notifications().setEmailSettings(
          { ...bob, workspaceId: mailWs },
          { enabled: false, locale: 'ru' },
        ),
      ).toBeNull();
      expect(await notifications().markAllNotificationsRead({ ...ann, workspaceId: aliceWs })).toBe(
        0,
      );

      expect(await notifications().markNotificationRead(ann, newest.id)).toEqual({
        status: 'read',
      });
      expect(await notifications().markNotificationRead(ann, newest.id)).toEqual({
        status: 'read',
      });
      expect(
        await notifications().markNotificationRead(ann, NotificationId.parse('test-no-such')),
      ).toEqual({ status: 'not_found' });
      expect((await notifications().listNotifications(ann)).unread).toBe(unread - 1);
      const adminUnread = (await notifications().listNotifications(admin)).unread;
      expect(await notifications().markAllNotificationsRead(ann)).toBe(unread - 1);
      expect((await notifications().listNotifications(ann)).unread).toBe(0);
      expect((await notifications().listNotifications(admin)).unread).toBe(adminUnread);

      // A blocked member sees nothing.
      await db.query(sql`
        UPDATE members SET blocked_at = now() WHERE workspace_id = ${mailWs} AND user_id = ${ann.userId}`);
      expect(await notifications().listNotifications(ann)).toEqual({
        notifications: [],
        unread: 0,
      });
      expect(await record(base.id, minutes(at, 30), [ask([ann.userId], 'Blocked')])).toEqual(
        recorded(0, 0, { notMember: 1 }),
      );
      await db.query(sql`
        UPDATE members SET blocked_at = NULL WHERE workspace_id = ${mailWs} AND user_id = ${ann.userId}`);
    });

    it('confirms an address only when the identity provider says it is verified', async () => {
      const auth = createAuthRepository(db);
      const identity = seededIdentity(ben.userId, 'mail-ben@example.com');
      await auth.signIn(identity);
      await auth.signIn({ ...identity, emailVerified: false });
      expect((await notifications().getEmailSettings(ben))?.addressConfirmed).toBe(false);
      await auth.signIn({ ...identity, emailVerified: true });
      expect((await notifications().getEmailSettings(ben))?.addressConfirmed).toBe(true);
      const [row] = await db.query(
        sql`SELECT email_confirmed_at FROM users WHERE id = ${ben.userId}`,
      );
      const confirmedAt = (row as { email_confirmed_at: Date }).email_confirmed_at;
      await auth.signIn({ ...identity, emailVerified: true });
      const [again] = await db.query(
        sql`SELECT email_confirmed_at FROM users WHERE id = ${ben.userId}`,
      );
      expect(again).toEqual({ email_confirmed_at: confirmedAt });
    });

    it('deletes notifications and bounce reports after 90 days', async () => {
      const base = await stored();
      const at = nextTime();
      await record(base.id, at, [ask([ben.userId], 'Old', 'inApp')]);
      const kept = nextTime();
      await record(base.id, kept, [ask([ben.userId], 'Kept', 'inApp')]);
      await db.query(sql`
        INSERT INTO email_bounces (provider_bounce_id, workspace_id, user_id, kind, bounced_at)
        VALUES ('test-old-bounce', ${mailWs}, ${ben.userId}, 'bounce', ${at})`);
      const deleted = await createWorkerRepository(db).deleteExpiredLogs(
        new Date(at.getTime() + 90 * 86_400_000 + 1000),
      );
      expect(deleted.notifications).toBeGreaterThanOrEqual(1);
      expect(deleted.emailBounces).toBe(1);
      const rows = await db.query(sql`
        SELECT message FROM notifications WHERE workbook_id = ${base.id}`);
      expect(rows).toEqual([{ message: 'Kept' }]);
    });

    it('pauses a workspace’s emails when its complaints are too many', async () => {
      const base = await stored();
      const at = nextTime();
      for (let i = 0; i < 20; i += 1) {
        const result = await record(base.id, minutes(at, i * 10), [
          ask([ann.userId, admin.userId], `Order ${String(i)}`),
        ]);
        expect(result).toEqual(recorded(2, 2));
      }
      const end = minutes(at, 200);
      const sent = await sendAll(end);
      expect(sent).toHaveLength(40);
      const [one, two] = sent;
      if (one === undefined || two === undefined) throw new Error('expected emails');
      const report = (id: string, messageId: string, kind: 'bounce' | 'complaint') => ({
        providerBounceId: id,
        providerMessageId: `test-msg-${messageId}`,
        kind,
        at: end,
      });
      expect(await delivery().recordBounces([report('test-b1', one.id, 'bounce')])).toBe(1);
      expect(await delivery().recordBounces([report('test-b1', one.id, 'bounce')])).toBe(0);
      expect(await delivery().recordBounces([report('test-b2', 'unknown', 'bounce')])).toBe(0);
      // One bounce in 40 emails is below the limit.
      expect(await delivery().pauseWorkspacesWithBadReputation(end)).toEqual([]);
      expect(await delivery().recordBounces([report('test-c1', two.id, 'complaint')])).toBe(1);
      expect(await delivery().pauseWorkspacesWithBadReputation(end)).toEqual([mailWs]);
      expect(await delivery().pauseWorkspacesWithBadReputation(end)).toEqual([]);
      expect((await notifications().getEmailSettings(admin))?.paused).toBe(true);

      await db.query(sql`UPDATE workspaces SET emails_paused_at = NULL WHERE id = ${mailWs}`);
      // Both reported users get no more emails.
      const later = minutes(end, 60);
      expect(await record(base.id, later, [ask([ann.userId, admin.userId], 'After')])).toEqual(
        recorded(2, 0),
      );
    });
  });

  describe('public links and abuse reports', () => {
    const links = () => createPublicLinkRepository(db);
    const view = () => createPublicViewRepository(db);
    const order = TableId.parse('order');
    let made = 0;
    /** A new link id and token hash. */
    const next = () => {
      made += 1;
      return {
        id: PublicLinkId.parse(`test-pl-${String(made)}`),
        tokenHash: createHash('sha256')
          .update(`test-public-${String(made)}`)
          .digest('hex'),
      };
    };
    /** A fresh workbook stored for Alice. */
    const stored = async () => {
      const base = freshWorkbook();
      await createWorkbookRepository(db).createWorkbook(alice, base);
      return base;
    };
    const create = async (
      workbookId: WorkbookId,
      options: { tableId?: TableId | null; expiresAt?: Date | null; who?: Actor } = {},
    ) => {
      const link = next();
      const result = await links().createPublicLink(options.who ?? alice, {
        ...link,
        workbookId,
        tableId: options.tableId === undefined ? null : options.tableId,
        expiresAt: options.expiresAt === undefined ? null : options.expiresAt,
      });
      return { result, ...link };
    };
    const reporter = (n: number) =>
      createHash('sha256')
        .update(`test-reporter-${String(n)}`)
        .digest('hex');
    const report = (n: number) => ({
      id: AbuseReportId.parse(`test-ar-${String(made)}-${String(n)}`),
      reason: 'scam' as const,
      details: '',
      reporterHash: reporter(n),
    });

    it('creates, lists and revokes links; a retry finds the same link; only admins write', async () => {
      const base = await stored();
      const whole = await create(base.id);
      expect(whole.result).toMatchObject({
        status: 'created',
        link: { id: whole.id, workbookId: base.id, tableId: null, expiresAt: null, reports: 0 },
      });
      const retried = await links().createPublicLink(alice, {
        id: whole.id,
        workbookId: base.id,
        tableId: null,
        expiresAt: null,
        tokenHash: next().tokenHash,
      });
      expect(retried).toMatchObject({ status: 'id_taken', link: { id: whole.id } });
      const table = await create(base.id, { tableId: order });
      expect(table.result).toMatchObject({ status: 'created', link: { tableId: 'order' } });

      expect((await links().listPublicLinks(carol, base.id)).map((l) => l.id)).toEqual([
        table.id,
        whole.id,
      ]);
      for (const who of [dave, carol]) {
        expect((await create(base.id, { who })).result).toEqual({ status: 'forbidden' });
        expect(await links().revokePublicLink(who, base.id, whole.id)).toEqual({
          status: 'forbidden',
        });
      }
      // A session that still says admin: the database finds no admin, so nothing is written.
      expect((await create(base.id, { who: demoted })).result).toEqual({ status: 'not_found' });
      expect(await links().revokePublicLink(demoted, base.id, whole.id)).toEqual({
        status: 'not_found',
      });
      expect(await links().revokePublicLink(alice, base.id, whole.id)).toMatchObject({
        status: 'revoked',
        link: { id: whole.id },
      });
      expect((await links().listPublicLinks(alice, base.id)).map((l) => l.id)).toEqual([table.id]);
      expect(await view().findPublicLink(whole.tokenHash, new Date())).toBeNull();
    });

    it('keeps other workspaces out (IDOR)', async () => {
      const base = await stored();
      const link = await create(base.id);
      for (const who of [bob, forged]) {
        expect(await links().listPublicLinks(who, base.id)).toEqual([]);
        expect(await links().revokePublicLink(who, base.id, link.id)).toEqual({
          status: 'not_found',
        });
        expect((await create(base.id, { who })).result).toEqual({ status: 'not_found' });
      }
      expect(await view().findPublicLink(link.tokenHash, new Date())).not.toBeNull();
    });

    it('refuses a missing table, a past expiry and more than maxPublicLinksPerWorkbook links', async () => {
      const base = await stored();
      expect(
        (await create(base.id, { tableId: TableId.parse('test-no-such-table') })).result,
      ).toEqual({ status: 'not_found' });
      await expect(create(base.id, { expiresAt: new Date(Date.now() - 60_000) })).rejects.toThrow();
      for (let n = 0; n < maxPublicLinksPerWorkbook; n += 1) {
        expect((await create(base.id)).result.status).toBe('created');
      }
      expect((await create(base.id)).result).toEqual({ status: 'too_many' });
    });

    it('shows the workbook of an active link only, read with the link', async () => {
      const base = await stored();
      const link = await create(base.id, { tableId: order });
      const now = new Date();
      const loaded = await view().loadPublicWorkbook(link.tokenHash, now);
      expect(loaded?.target).toMatchObject({
        workspaceId: aliceWs,
        linkId: link.id,
        workbookId: base.id,
        tableId: 'order',
        revision: base.revision,
      });
      expect(loaded?.state.workbook).toEqual(inStoredOrder(base));
      expect(await view().findPublicLink('e'.repeat(64), now)).toBeNull();

      // Expired at a later time; the workbook deleted.
      const expiring = await create(base.id, { expiresAt: new Date(now.getTime() + 60_000) });
      expect(await view().findPublicLink(expiring.tokenHash, now)).not.toBeNull();
      expect(
        await view().findPublicLink(expiring.tokenHash, new Date(now.getTime() + 120_000)),
      ).toBeNull();
      expect(await createWorkbookRepository(db).deleteWorkbook(alice, base.id)).toEqual({
        status: 'deleted',
      });
      expect(await view().loadPublicWorkbook(link.tokenHash, now)).toBeNull();
    });

    it('counts one report per visitor and disables the link at abuseReportsToDisableLink', async () => {
      const base = await stored();
      const link = await create(base.id);
      const now = new Date();
      for (let n = 1; n < abuseReportsToDisableLink; n += 1) {
        expect(await view().reportPublicLink(link.tokenHash, now, report(n))).toEqual({
          status: 'received',
          disabled: false,
        });
        // The same visitor again changes nothing.
        expect(await view().reportPublicLink(link.tokenHash, now, report(n))).toEqual({
          status: 'received',
          disabled: false,
        });
      }
      const [listed] = await links().listPublicLinks(alice, base.id);
      expect(listed).toMatchObject({ reports: abuseReportsToDisableLink - 1, disabledAt: null });

      expect(
        await view().reportPublicLink(link.tokenHash, now, report(abuseReportsToDisableLink)),
      ).toEqual({ status: 'received', disabled: true });
      expect(await view().findPublicLink(link.tokenHash, now)).toBeNull();
      expect(await view().reportPublicLink(link.tokenHash, now, report(99))).toEqual({
        status: 'not_found',
      });
      const [disabled] = await links().listPublicLinks(alice, base.id);
      expect(disabled?.disabledAt).not.toBeNull();
      expect(disabled?.reports).toBe(abuseReportsToDisableLink);
      const logged = await db.query(sql`
        SELECT workspace_id, user_id, detail FROM security_log
        WHERE event = 'public_link.disabled' AND detail->>'link' = ${link.id}`);
      expect(logged).toEqual([
        {
          workspace_id: aliceWs,
          user_id: null,
          detail: { link: link.id, reports: abuseReportsToDisableLink },
        },
      ]);
    });
  });

  describe('drafts, snapshots and the operations log', () => {
    const drafts = () => createBranchRepository(db);
    const snapshots = () => createSnapshotRepository(db);
    const log = () => createOperationLogRepository(db);
    const op = (id: string, to: string) =>
      Operation.parse({
        id,
        at: '2026-12-26T10:00:00Z',
        kind: 'setCellValue',
        cell: { tableId: 'prices', cellId: 'prices-item-1', rowId: 'r1', columnId: 'item' },
        presence: 'existing',
        from: { type: 'text', value: 'x' },
        to: { type: 'text', value: to },
      });
    /** A fresh workbook stored for Alice. */
    const stored = async () => {
      const base = freshWorkbook();
      await createWorkbookRepository(db).createWorkbook(alice, base);
      return base;
    };
    let branches = 0;
    const append = (
      who: Actor,
      workbookId: WorkbookId,
      expectedChanges: number,
      operations: readonly Operation[],
      baseRevision = 0,
    ) => {
      branches += 1;
      return drafts().appendDraftChanges(who, workbookId, {
        newBranchId: BranchId.parse(`test-br-${String(branches)}`),
        baseRevision,
        expectedChanges,
        operations,
      });
    };

    it('logs every operation applied to main with its revision and author, with the save', async () => {
      const base = await stored();
      const workbooks = createWorkbookRepository(db);
      const next = { ...withCellValue(base, 'prices-item-1', text('Tea')), revision: 1 };
      const batch = [op('test-op-a', 'Tea'), op('test-op-b', 'Coffee')];
      expect(
        await workbooks.saveWorkbookParts(alice, base, next, { operations: batch }),
      ).toMatchObject({ status: 'saved', revision: 1 });
      const entries = await log().listOperationLog(carol, base.id);
      expect(entries).toEqual([
        expect.objectContaining({
          revision: 1,
          seq: 0,
          operation: batch[0],
          authorId: alice.userId,
        }),
        expect.objectContaining({
          revision: 1,
          seq: 1,
          operation: batch[1],
          authorId: alice.userId,
        }),
      ]);
      expect(await log().listOperationLog(carol, base.id, 1)).toEqual([]);

      // A refused save logs nothing: the log is written in the save's transaction.
      const stale = { ...withCellValue(base, 'prices-item-1', text('Milk')), revision: 1 };
      expect(
        await workbooks.saveWorkbookParts(alice, base, stale, {
          operations: [op('test-op-c', 'M')],
        }),
      ).toEqual({ status: 'conflict', revision: 1 });
      // A value update that keeps the revision (the worker's kind of save) logs nothing either.
      const values = withCellValue(next, 'prices-item-1', text('Tea!'));
      expect(await workbooks.saveWorkbookParts(alice, next, values)).toMatchObject({
        status: 'saved',
      });
      expect(await log().listOperationLog(alice, base.id)).toHaveLength(2);

      // Other workspaces see nothing, forged sessions neither.
      expect(await log().listOperationLog(bob, base.id)).toEqual([]);
      expect(await log().listOperationLog(forged, base.id)).toEqual([]);
    });

    it('stores member operations as changes on their own open draft, main untouched', async () => {
      const base = await stored();
      const first = await append(dave, base.id, 0, [op('test-d-1', 'A')]);
      expect(first).toMatchObject({
        status: 'appended',
        changes: 1,
        branch: { authorId: dave.userId, workbookId: base.id, baseRevision: 0, status: 'open' },
      });
      if (first.status !== 'appended') throw new Error('not appended');
      // The next append finds the same open draft (no second one is made).
      const second = await append(dave, base.id, 1, [op('test-d-2', 'B'), op('test-d-3', 'C')]);
      expect(second).toMatchObject({
        status: 'appended',
        changes: 3,
        branch: { id: first.branch.id },
      });

      const draft = await drafts().loadOpenDraft(dave, base.id);
      expect(draft?.branch.id).toBe(first.branch.id);
      expect(
        draft?.changes.map((c) => [c.seq, c.operation.id, c.authorId, c.baseRevision]),
      ).toEqual([
        [1, 'test-d-1', dave.userId, 0],
        [2, 'test-d-2', dave.userId, 0],
        [3, 'test-d-3', dave.userId, 0],
      ]);

      // Main is unchanged and logs nothing.
      const main = await createWorkbookRepository(db).loadWorkbook(alice, base.id);
      expect(main?.revision).toBe(0);
      expect(main).toEqual(inStoredOrder(base));
      expect(await log().listOperationLog(alice, base.id)).toEqual([]);

      // An outdated view: the draft or main moved.
      expect(await append(dave, base.id, 1, [op('test-d-4', 'D')])).toEqual({
        status: 'draft_changed',
        changes: 3,
      });
      expect(await append(dave, base.id, 3, [op('test-d-5', 'E')], 4)).toEqual({
        status: 'conflict',
        revision: 0,
      });
      expect((await drafts().loadOpenDraft(dave, base.id))?.changes).toHaveLength(3);
    });

    it('keeps drafts to their author and refuses admins, viewers and other workspaces', async () => {
      const base = await stored();
      await append(dave, base.id, 0, [op('test-e-1', 'A')]);
      // Only the author sees the draft.
      expect(await drafts().loadOpenDraft(alice, base.id)).toBeNull();
      expect(await drafts().loadOpenDraft(carol, base.id)).toBeNull();
      expect(await drafts().loadOpenDraft(bob, base.id)).toBeNull();
      expect(await drafts().loadOpenDraft(forged, base.id)).toBeNull();

      expect(await append(alice, base.id, 0, [op('test-e-2', 'B')])).toEqual({
        status: 'forbidden',
      });
      expect(await append(carol, base.id, 0, [op('test-e-3', 'C')])).toEqual({
        status: 'forbidden',
      });
      // A session that says member while the database says viewer writes nothing.
      expect(await append({ ...carol, role: 'member' }, base.id, 0, [op('test-e-4', 'D')])).toEqual(
        { status: 'forbidden' },
      );
      // Another workspace's member never finds the workbook.
      expect(
        await append({ ...forged, role: 'member' }, base.id, 0, [op('test-e-5', 'E')]),
      ).toEqual({ status: 'not_found' });
      const rows = await db.query(sql`
        SELECT author_id FROM branches WHERE workspace_id = ${aliceWs} AND workbook_id = ${base.id}`);
      expect(rows).toEqual([{ author_id: dave.userId }]);

      // At most one open draft per author and workbook.
      await expect(
        db.query(sql`
          INSERT INTO branches (workspace_id, id, workbook_id, author_id, base_revision)
          VALUES (${aliceWs}, 'test-br-dup', ${base.id}, ${dave.userId}, 0)`),
      ).rejects.toThrow();

      // A deleted workbook hides its draft.
      await createWorkbookRepository(db).deleteWorkbook(alice, base.id);
      expect(await drafts().loadOpenDraft(dave, base.id)).toBeNull();
      expect(await append(dave, base.id, 1, [op('test-e-6', 'F')])).toEqual({
        status: 'not_found',
      });
    });

    it('takes immutable snapshots of main, which any member reads', async () => {
      const base = await stored();
      const id = SnapshotId.parse(`snap-${base.id}`);
      const created = await snapshots().createSnapshot(alice, {
        id,
        workbookId: base.id,
        name: 'Before',
      });
      expect(created).toMatchObject({
        status: 'created',
        snapshot: { id, workbookId: base.id, name: 'Before', revision: 0, createdBy: alice.userId },
      });
      expect(
        await snapshots().createSnapshot(alice, { id, workbookId: base.id, name: 'Again' }),
      ).toEqual({ status: 'id_taken' });
      expect(
        await snapshots().createSnapshot(carol, {
          id: SnapshotId.parse(`snap2-${base.id}`),
          workbookId: base.id,
          name: 'X',
        }),
      ).toEqual({ status: 'forbidden' });
      // Members take snapshots too (P44), under a name not used in the workbook (case ignored).
      expect(
        await snapshots().createSnapshot(dave, {
          id: SnapshotId.parse(`snap3-${base.id}`),
          workbookId: base.id,
          name: 'BEFORE',
        }),
      ).toEqual({ status: 'name_taken' });
      const byMember = SnapshotId.parse(`snap4-${base.id}`);
      expect(
        await snapshots().createSnapshot(demoted, {
          id: byMember,
          workbookId: base.id,
          name: 'Dave’s copy',
        }),
      ).toMatchObject({
        status: 'created',
        snapshot: { createdBy: dave.userId, createdByName: 'Dave' },
      });
      // The database refuses a second name too, even past the repository.
      await expect(
        db.query(sql`
          INSERT INTO snapshots (workspace_id, id, workbook_id, name, revision, state)
          VALUES (${aliceWs}, ${`snap5-${base.id}`}, ${base.id}, 'before', 0, '{}'::jsonb)`),
      ).rejects.toThrow(/snapshots_name_key/);

      expect((await snapshots().listSnapshots(carol, base.id)).map((s) => s.id).sort()).toEqual(
        [id, byMember].sort(),
      );
      const read = await snapshots().loadSnapshot(carol, base.id, id);
      expect(read?.workbook).toEqual(
        await createWorkbookRepository(db).loadWorkbook(alice, base.id),
      );
      expect(await snapshots().listSnapshots(bob, base.id)).toEqual([]);
      expect(await snapshots().loadSnapshot(bob, base.id, id)).toBeNull();
      expect(await snapshots().loadSnapshot(forged, base.id, id)).toBeNull();

      // Immutable: the database refuses any change.
      await expect(
        db.query(
          sql`UPDATE snapshots SET name = 'Changed' WHERE workspace_id = ${aliceWs} AND id = ${id}`,
        ),
      ).rejects.toThrow(/immutable/);
      await expect(
        db.query(sql`
          UPDATE snapshots SET state = jsonb_set(state, '{name}', '"Changed"')
          WHERE workspace_id = ${aliceWs} AND id = ${id}`),
      ).rejects.toThrow(/immutable/);
      // Main moves on; the snapshot stays as it was.
      const next = { ...withCellValue(base, 'prices-item-1', text('Later')), revision: 1 };
      await createWorkbookRepository(db).saveWorkbookParts(alice, base, next);
      expect((await snapshots().loadSnapshot(alice, base.id, id))?.workbook.revision).toBe(0);
    });

    it('keeps a snapshot when the account that took it is deleted', async () => {
      const base = await stored();
      await db.query(sql`
        INSERT INTO users (id, email, display_name)
        VALUES ('test-snap-admin', 'snap-admin@example.com', 'Snap')`);
      await db.query(sql`
        INSERT INTO members (workspace_id, user_id, role)
        VALUES (${aliceWs}, 'test-snap-admin', 'admin')`);
      const admin: Actor = { ...alice, userId: UserId.parse('test-snap-admin') };
      const id = SnapshotId.parse(`snap-user-${base.id}`);
      await snapshots().createSnapshot(admin, { id, workbookId: base.id, name: 'Kept' });
      await db.query(sql`DELETE FROM users WHERE id = 'test-snap-admin'`);
      const [summary] = await snapshots().listSnapshots(alice, base.id);
      expect(summary).toMatchObject({ id, name: 'Kept', createdBy: null, createdByName: null });
    });

    it('logs a rollback as a new revision with what it restored, and loads what it undoes', async () => {
      const base = await stored();
      const workbooks = createWorkbookRepository(db);
      const tea = { ...withCellValue(base, 'prices-item-1', text('Tea')), revision: 1 };
      await workbooks.saveWorkbookParts(alice, base, tea, { operations: [op('test-r-1', 'Tea')] });
      const milk = { ...withCellValue(tea, 'prices-item-1', text('Milk')), revision: 2 };
      const batch = [op('test-r-2', 'Milk'), op('test-r-3', 'Milk')];
      await workbooks.saveWorkbookParts(alice, tea, milk, { operations: batch });

      expect(await log().loadRollbackOperations(carol, base.id, 0, 2)).toEqual({
        status: 'listed',
        operations: [op('test-r-1', 'Tea'), ...batch],
      });
      expect(await log().loadRollbackOperations(carol, base.id, 1, 2)).toEqual({
        status: 'listed',
        operations: batch,
      });
      // Revision 3 is not logged (yet): nothing can be undone through it.
      expect(await log().loadRollbackOperations(carol, base.id, 1, 3)).toEqual({
        status: 'incomplete',
      });
      expect(await log().loadRollbackOperations(bob, base.id, 1, 2)).toEqual({
        status: 'incomplete',
      });

      const snapshotId = SnapshotId.parse(`snap-r-${base.id}`);
      const back = { ...withCellValue(milk, 'prices-item-1', text('Tea')), revision: 3 };
      expect(
        await workbooks.saveWorkbookParts(alice, milk, back, {
          operations: [op('test-r-4', 'Tea')],
          rollback: { revision: 1, snapshotId, snapshotName: 'After tea' },
        }),
      ).toMatchObject({ status: 'saved', revision: 3 });
      expect((await log().listOperationLog(carol, base.id, 2))[0]).toMatchObject({
        revision: 3,
        authorId: alice.userId,
        branchId: null,
        rollbackRevision: 1,
        rollbackSnapshotId: snapshotId,
        rollbackSnapshotName: 'After tea',
      });

      const history = await log().listRevisionHistory(carol, base.id, null);
      expect(history.nextBefore).toBeNull();
      expect(history.revisions.map((r) => r.revision)).toEqual([3, 2, 1]);
      expect(history.revisions[0]).toMatchObject({
        operations: 1,
        kinds: [{ kind: 'setCellValue', count: 1 }],
        rollback: { revision: 1, snapshotId, snapshotName: 'After tea' },
      });
      expect(history.revisions[1]).toMatchObject({
        revision: 2,
        operations: 2,
        kinds: [{ kind: 'setCellValue', count: 2 }],
        rollback: null,
      });
      expect(
        (await log().listRevisionHistory(carol, base.id, 2)).revisions.map((r) => r.revision),
      ).toEqual([1]);
      expect((await log().listRevisionHistory(bob, base.id, null)).revisions).toEqual([]);
      expect((await log().listRevisionHistory(forged, base.id, null)).revisions).toEqual([]);
    });

    it('submits a member draft, lists it to admins only and rejects only that draft', async () => {
      const base = await stored();
      expect(await drafts().submitDraft(dave, base.id, 'Nothing yet')).toEqual({
        status: 'no_draft',
      });
      const appended = await append(dave, base.id, 0, [op('test-s-1', 'A')]);
      if (appended.status !== 'appended') throw new Error('not appended');
      for (const who of [alice, carol, { ...carol, role: 'member' as const }]) {
        expect((await drafts().submitDraft(who, base.id, 'X')).status).toBe('forbidden');
      }
      expect(await drafts().submitDraft({ ...forged, role: 'member' }, base.id, 'X')).toEqual({
        status: 'not_found',
      });
      const submitted = await drafts().submitDraft(dave, base.id, 'New prices');
      expect(submitted).toMatchObject({
        status: 'submitted',
        draft: {
          branchId: appended.branch.id,
          name: 'New prices',
          authorId: dave.userId,
          authorName: 'Dave',
          status: 'submitted',
          changes: 1,
          decidedAt: null,
        },
      });
      // Dave keeps editing: a new open draft; a second submission waits for the first decision.
      expect((await append(dave, base.id, 0, [op('test-s-2', 'B')])).status).toBe('appended');
      expect(await drafts().submitDraft(dave, base.id, 'More')).toEqual({
        status: 'already_submitted',
      });
      const mine = await drafts().loadAuthorDrafts(dave, base.id);
      expect(mine.submitted?.changes.map((c) => c.operation.id)).toEqual(['test-s-1']);
      expect(mine.open?.changes.map((c) => c.operation.id)).toEqual(['test-s-2']);
      expect(await drafts().loadAuthorDrafts(alice, base.id)).toEqual({
        submitted: null,
        open: null,
      });

      expect((await drafts().listSubmittedDrafts(alice, base.id)).map((d) => d.name)).toEqual([
        'New prices',
      ]);
      for (const who of [dave, carol, demoted, forged]) {
        expect(await drafts().listSubmittedDrafts(who, base.id)).toEqual([]);
        expect(await drafts().loadSubmittedDraft(who, base.id, appended.branch.id)).toBeNull();
      }
      const review = await drafts().loadSubmittedDraft(alice, base.id, appended.branch.id);
      expect(review?.changes.map((c) => c.operation.id)).toEqual(['test-s-1']);

      expect(await drafts().rejectDraft(dave, base.id, appended.branch.id, null)).toEqual({
        status: 'forbidden',
      });
      expect(await drafts().rejectDraft(demoted, base.id, appended.branch.id, null)).toEqual({
        status: 'forbidden',
      });
      expect(
        await drafts().rejectDraft(alice, base.id, BranchId.parse('test-br-none'), null),
      ).toEqual({ status: 'not_found' });
      const rejected = await drafts().rejectDraft(alice, base.id, appended.branch.id, 'Not now');
      expect(rejected).toMatchObject({
        status: 'rejected',
        draft: { status: 'rejected', note: 'Not now', mergedRevision: null },
      });
      expect(await drafts().rejectDraft(alice, base.id, appended.branch.id, null)).toEqual({
        status: 'not_submitted',
      });
      // Only that draft changed: Dave's open draft is still there, and he can submit it now.
      const after = await drafts().loadMyDrafts(dave, base.id);
      expect(after?.lastDecision).toMatchObject({ status: 'rejected', note: 'Not now' });
      expect(after?.open?.changes).toBe(1);
      expect(after?.submitted).toBeNull();
      expect(await drafts().loadMyDrafts({ ...forged, role: 'member' }, base.id)).toBeNull();
      expect((await drafts().submitDraft(dave, base.id, 'More')).status).toBe('submitted');
    });

    it('merges a submitted draft with the save, logging its author and name', async () => {
      const base = await stored();
      const appended = await append(dave, base.id, 0, [op('test-m-1', 'Tea')]);
      if (appended.status !== 'appended') throw new Error('not appended');
      await drafts().submitDraft(dave, base.id, 'Tea please');
      const workbooks = createWorkbookRepository(db);
      const next = { ...withCellValue(base, 'prices-item-1', text('Tea')), revision: 1 };
      const merge = { branchId: appended.branch.id, note: 'Thanks' };
      const operations = [op('test-m-1', 'Tea')];
      expect(
        await workbooks.saveWorkbookParts(alice, base, next, { operations, merge }),
      ).toMatchObject({ status: 'saved', revision: 1 });
      expect(await log().listOperationLog(alice, base.id)).toEqual([
        expect.objectContaining({
          revision: 1,
          authorId: dave.userId,
          authorName: 'Dave',
          branchId: appended.branch.id,
          branchName: 'Tea please',
        }),
      ]);
      expect((await drafts().loadMyDrafts(dave, base.id))?.lastDecision).toMatchObject({
        status: 'approved',
        note: 'Thanks',
        mergedRevision: 1,
      });
      expect(await log().loadOperationsSince(alice, base.id, 0)).toEqual({
        status: 'listed',
        operations,
      });
      expect(await log().loadOperationsSince(alice, base.id, 1)).toEqual({
        status: 'listed',
        operations: [],
      });

      // Decided already: a second merge writes nothing, not even the revision.
      const again = { ...withCellValue(next, 'prices-item-1', text('Milk')), revision: 2 };
      expect(await workbooks.saveWorkbookParts(alice, next, again, { operations, merge })).toEqual({
        status: 'draft_changed',
      });
      expect((await workbooks.loadWorkbook(alice, base.id))?.revision).toBe(1);

      // An admin's direct change is logged with the admin's name and no draft.
      const direct = { ...withCellValue(next, 'prices-item-1', text('Milk')), revision: 2 };
      await workbooks.saveWorkbookParts(alice, next, direct, {
        operations: [op('test-m-2', 'Milk')],
      });
      expect((await log().listOperationLog(alice, base.id, 1))[0]).toMatchObject({
        authorId: alice.userId,
        branchId: null,
        branchName: null,
      });
    });
  });

  describe('invitations', () => {
    const invWs = WorkspaceId.parse('test-inv-ws');
    const invAdmin: Actor = {
      userId: UserId.parse('test-inv-admin'),
      workspaceId: invWs,
      role: 'admin',
    };
    const invViewer: Actor = {
      userId: UserId.parse('test-inv-vic'),
      workspaceId: invWs,
      role: 'viewer',
    };
    /** Invited later; works in a personal workspace of their own until then. */
    const ivy: Actor = {
      userId: UserId.parse('test-inv-ivy'),
      workspaceId: WorkspaceId.parse('test-inv-ivy-ws'),
      role: 'admin',
    };
    const eve: Actor = {
      userId: UserId.parse('test-inv-eve'),
      workspaceId: WorkspaceId.parse('test-inv-eve-ws'),
      role: 'admin',
    };
    /** Bob, an admin of another workspace, pretending to act in this one. */
    const forgedAdmin: Actor = { ...bob, workspaceId: invWs };
    const repo = () => createInvitationRepository(db);
    const delivery = () => createInvitationDeliveryRepository(db);
    let ids = 0;
    const nextId = () => {
      ids += 1;
      return InvitationId.parse(`test-inv-${String(ids)}`);
    };
    const invite = (
      email: string,
      role: 'admin' | 'member' | 'viewer' = 'member',
      who = invAdmin,
    ) => repo().createInvitation(who, { id: nextId(), email, role, locale: 'ru' });
    const created = async (email: string, role: 'admin' | 'member' | 'viewer' = 'member') => {
      const result = await invite(email, role);
      if (result.status !== 'created') throw new Error(`not created: ${result.status}`);
      return result.invitation;
    };
    let tokens = 0;
    const tokenHash = () => {
      tokens += 1;
      return createHash('sha256')
        .update(`test-invitation-${String(tokens)}`)
        .digest('hex');
    };
    /** Claims every due invitation email, as the worker does, and marks it sent. */
    const sendAll = async (at: Date) => {
      const sent = [];
      for (;;) {
        const hash = tokenHash();
        const email = await delivery().claimNextInvitationEmail(at, hash);
        if (email === null) return sent;
        sent.push({ ...email, hash });
        await delivery().markInvitationEmailSent(
          email.workspaceId,
          email.id,
          `test-inv-msg-${email.id}`,
          at,
        );
      }
    };
    const row = async (id: InvitationId) => {
      const [found] = await db.query(sql`
        SELECT email_status, email_error_code, token_hash IS NOT NULL AS has_token
        FROM invitations WHERE id = ${id}`);
      return found;
    };

    beforeAll(async () => {
      await db.query(sql`
        INSERT INTO users (id, email, display_name) VALUES
          (${invAdmin.userId}, 'inv-admin@example.com', 'Inv admin'),
          (${invViewer.userId}, 'inv-vic@example.com', 'Vic'),
          (${ivy.userId}, 'ivy@example.com', 'Ivy'),
          (${eve.userId}, 'eve@example.com', 'Eve')`);
      await db.query(sql`
        INSERT INTO workspaces (id, name) VALUES
          (${invWs}, 'Invitations'), (${ivy.workspaceId}, 'Ivy'), (${eve.workspaceId}, 'Eve')`);
      await db.query(sql`
        INSERT INTO members (workspace_id, user_id, role) VALUES
          (${invWs}, ${invAdmin.userId}, 'admin'), (${invWs}, ${invViewer.userId}, 'viewer'),
          (${ivy.workspaceId}, ${ivy.userId}, 'admin'), (${eve.workspaceId}, ${eve.userId}, 'admin')`);
    });

    it('lets only admins of the workspace invite, list and revoke', async () => {
      const invitation = await created('Ola@Example.com');
      expect(invitation).toMatchObject({
        email: 'ola@example.com',
        role: 'member',
        status: 'pending',
        emailStatus: 'pending',
      });
      expect(invitation.expiresAt.getTime() - invitation.createdAt.getTime()).toBe(
        invitationExpiryHours * 3_600_000,
      );
      expect((await repo().listInvitations(invAdmin)).map((i) => i.id)).toContain(invitation.id);
      // Addresses are for admins of the workspace only.
      expect(await repo().listInvitations(invViewer)).toEqual([]);
      expect(await repo().listInvitations(forgedAdmin)).toEqual([]);
      expect((await repo().listInvitations(bob)).map((i) => i.id)).not.toContain(invitation.id);
      expect(await invite('ola@example.com')).toEqual({ status: 'already_invited' });
      expect(await invite('inv-vic@example.com')).toEqual({ status: 'already_member' });
      expect(await invite('new@example.com', 'member', invViewer)).toEqual({ status: 'forbidden' });
      expect(await invite('new@example.com', 'member', forgedAdmin)).toEqual({
        status: 'forbidden',
      });

      expect(await repo().revokeInvitation(invViewer, invitation.id)).toEqual({
        status: 'forbidden',
      });
      expect(await repo().revokeInvitation(forgedAdmin, invitation.id)).toEqual({
        status: 'forbidden',
      });
      expect(await repo().revokeInvitation(bob, invitation.id)).toEqual({ status: 'not_found' });
      expect(await repo().revokeInvitation(invAdmin, invitation.id)).toEqual({
        status: 'revoked',
        email: 'ola@example.com',
      });
      expect(await repo().revokeInvitation(invAdmin, invitation.id)).toEqual({
        status: 'unchanged',
      });
      expect((await repo().listInvitations(invAdmin)).map((i) => i.id)).not.toContain(
        invitation.id,
      );
      // Revoked: the address may be invited again.
      expect((await invite('ola@example.com')).status).toBe('created');
    });

    it('emails a new token per attempt and accepts only the latest, for the invited account', async () => {
      const invitation = await created('ivy@example.com', 'viewer');
      const at = new Date();
      let first = tokenHash();
      let claimed = await delivery().claimNextInvitationEmail(at, first);
      // Earlier tests left invitations too: take ours.
      while (claimed !== null && claimed.id !== invitation.id) {
        await delivery().markInvitationEmailSent(
          claimed.workspaceId,
          claimed.id,
          `test-inv-msg-${claimed.id}`,
          at,
        );
        first = tokenHash();
        claimed = await delivery().claimNextInvitationEmail(at, first);
      }
      expect(claimed).toMatchObject({
        workspaceId: invWs,
        id: invitation.id,
        address: 'ivy@example.com',
        locale: 'ru',
        role: 'viewer',
        workspaceName: 'Invitations',
        inviterName: 'Inv admin',
        attempts: 1,
      });
      expect(
        await delivery().markInvitationEmailFailed(invWs, invitation.id, 'timeout', true),
      ).toBe('retry');
      // Not again before emailRetryMillis.
      const early = await sendAll(at);
      expect(early.map((e) => e.id)).not.toContain(invitation.id);
      const sent = await sendAll(new Date(at.getTime() + 61_000));
      const second = sent.find((e) => e.id === invitation.id);
      expect(second?.attempts).toBe(2);
      if (second === undefined) throw new Error('expected the second attempt');
      expect(await row(invitation.id)).toEqual({
        email_status: 'sent',
        email_error_code: null,
        has_token: true,
      });

      // The first attempt's token no longer works; another account cannot use the latest.
      expect(await repo().acceptInvitation(ivy, first)).toEqual({ status: 'not_found' });
      expect(await repo().acceptInvitation(eve, second.hash)).toEqual({ status: 'wrong_account' });
      // A forged actor (not a member of the workspace it names) gets nothing.
      expect(await repo().acceptInvitation({ ...ivy, workspaceId: invWs }, second.hash)).toEqual({
        status: 'not_found',
      });
      expect(await repo().acceptInvitation(ivy, second.hash)).toEqual({
        status: 'accepted',
        actor: { userId: ivy.userId, workspaceId: invWs, role: 'viewer' },
        invitationId: invitation.id,
        again: false,
      });
      const members = await createWorkspaceRepository(db).listMembers(invAdmin);
      expect(members.find((m) => m.userId === ivy.userId)).toMatchObject({
        role: 'viewer',
        blocked: false,
      });
      // A retry answers the same; nobody else can use it.
      expect(await repo().acceptInvitation(ivy, second.hash)).toMatchObject({
        status: 'accepted',
        again: true,
      });
      expect(await repo().acceptInvitation(eve, second.hash)).toEqual({ status: 'not_found' });
      expect(await repo().revokeInvitation(invAdmin, invitation.id)).toEqual({
        status: 'accepted',
      });
      expect((await repo().listInvitations(invAdmin)).map((i) => i.id)).not.toContain(
        invitation.id,
      );
      // Ivy is a member now: no new invitation for her address.
      expect(await invite('ivy@example.com')).toEqual({ status: 'already_member' });
      // Blocked there, accepting again is refused.
      await db.query(
        sql`UPDATE members SET blocked_at = now() WHERE workspace_id = ${invWs} AND user_id = ${ivy.userId}`,
      );
      expect(await repo().acceptInvitation(ivy, second.hash)).toEqual({ status: 'blocked' });
      await db.query(
        sql`UPDATE members SET blocked_at = NULL WHERE workspace_id = ${invWs} AND user_id = ${ivy.userId}`,
      );
    });

    it('refuses an expired link, lists it as expired and never emails it', async () => {
      const invitation = await created('eve@example.com', 'member');
      const hash = tokenHash();
      await db.query(sql`
        UPDATE invitations
        SET created_at = now() - interval '4 days', expires_at = now() - interval '1 day',
          token_hash = ${hash}
        WHERE workspace_id = ${invWs} AND id = ${invitation.id}`);
      expect(await repo().acceptInvitation(eve, hash)).toEqual({ status: 'expired' });
      const listed = (await repo().listInvitations(invAdmin)).find((i) => i.id === invitation.id);
      expect(listed?.status).toBe('expired');
      expect((await sendAll(new Date())).map((e) => e.id)).not.toContain(invitation.id);
      expect(await row(invitation.id)).toMatchObject({
        email_status: 'failed',
        email_error_code: 'notAllowed',
      });
      // Its link expired: the address may be invited again.
      expect((await invite('eve@example.com')).status).toBe('created');
    });

    it('stops at the daily cap of the workspace', async () => {
      const capWs = WorkspaceId.parse('test-inv-cap-ws');
      const capAdmin: Actor = {
        userId: UserId.parse('test-inv-cap'),
        workspaceId: capWs,
        role: 'admin',
      };
      await db.query(
        sql`INSERT INTO users (id, email, display_name) VALUES (${capAdmin.userId}, 'inv-cap@example.com', 'Cap')`,
      );
      await db.query(sql`INSERT INTO workspaces (id, name) VALUES (${capWs}, 'Cap')`);
      await db.query(
        sql`INSERT INTO members (workspace_id, user_id, role) VALUES (${capWs}, ${capAdmin.userId}, 'admin')`,
      );
      for (let i = 0; i < invitationsPerWorkspacePerDay; i += 1) {
        expect((await invite(`cap-${String(i)}@example.com`, 'viewer', capAdmin)).status).toBe(
          'created',
        );
      }
      expect(await invite('one-more@example.com', 'viewer', capAdmin)).toEqual({
        status: 'daily_cap',
      });
      // Another workspace has its own cap.
      expect((await invite('one-more@example.com')).status).toBe('created');
    });

    it('records bounces of invitation emails and sends no more to that address', async () => {
      const invitation = await created('bouncy@example.com');
      const at = new Date();
      expect((await sendAll(at)).map((e) => e.id)).toContain(invitation.id);
      const report = {
        providerBounceId: 'test-inv-bounce',
        providerMessageId: `test-inv-msg-${invitation.id}`,
        kind: 'bounce' as const,
        at,
      };
      const notifications = createNotificationDeliveryRepository(db);
      expect(await notifications.recordBounces([report])).toBe(1);
      expect(await notifications.recordBounces([report])).toBe(0);
      const [bounce] = await db.query(sql`
        SELECT user_id, invitation_id FROM email_bounces WHERE provider_bounce_id = 'test-inv-bounce'`);
      expect(bounce).toEqual({ user_id: null, invitation_id: invitation.id });
      expect(await repo().revokeInvitation(invAdmin, invitation.id)).toMatchObject({
        status: 'revoked',
      });
      const again = await created('bouncy@example.com');
      expect((await sendAll(at)).map((e) => e.id)).not.toContain(again.id);
      expect(await row(again.id)).toMatchObject({
        email_status: 'failed',
        email_error_code: 'notAllowed',
      });
    });

    it('sends no invitation while the workspace’s emails are paused', async () => {
      const invitation = await created('paused@example.com');
      await db.query(sql`UPDATE workspaces SET emails_paused_at = now() WHERE id = ${invWs}`);
      expect((await sendAll(new Date())).map((e) => e.id)).not.toContain(invitation.id);
      await db.query(sql`UPDATE workspaces SET emails_paused_at = NULL WHERE id = ${invWs}`);
      expect(await row(invitation.id)).toMatchObject({
        email_status: 'failed',
        email_error_code: 'notAllowed',
      });
    });
  });

  describe('users, workspaces and members', () => {
    const repo = () => createWorkspaceRepository(db);

    it('shows the actor their own account, workspace and fellow members', async () => {
      expect(await repo().getCurrentUser(alice)).toEqual({
        id: alice.userId,
        email: 'alice@example.com',
        displayName: 'Alice',
      });
      expect(await repo().getWorkspace(alice)).toEqual({ id: aliceWs, name: 'Alice’s workspace' });
      expect((await repo().listMembers(alice)).map((m) => [m.displayName, m.role])).toEqual([
        ['Alice', 'admin'],
        ['Carol', 'viewer'],
        ['Dave', 'member'],
      ]);
    });

    it('IDOR: a forged workspace shows nothing', async () => {
      expect(await repo().getCurrentUser(forged)).toBeNull();
      expect(await repo().getWorkspace(forged)).toBeNull();
      expect(await repo().listMembers(forged)).toEqual([]);
      expect((await repo().listMembers(bob)).map((m) => m.displayName)).toEqual(['Bob']);
    });
  });

  describe('role changes and blocking', () => {
    const repo = () => createWorkspaceRepository(db);
    const frankId = UserId.parse('test-frank');
    const frank: Actor = { userId: frankId, workspaceId: aliceWs, role: 'member' };
    const frankAsAdmin: Actor = { ...frank, role: 'admin' };
    const roleOf = async (userId: UserId) =>
      (await repo().listMembers(alice)).find((m) => m.userId === userId)?.role;

    beforeAll(async () => {
      await db.query(sql`
        INSERT INTO users (id, email, display_name) VALUES ('test-frank', 'frank@example.com', 'Frank')`);
      await db.query(sql`
        INSERT INTO members (workspace_id, user_id, role) VALUES (${aliceWs}, 'test-frank', 'member')`);
    });

    it('lets an admin change a role; the new role holds from the next query on', async () => {
      expect(await repo().changeMemberRole(alice, frankId, 'viewer')).toEqual({
        status: 'changed',
        previousRole: 'member',
        role: 'viewer',
      });
      expect(await roleOf(frankId)).toBe('viewer');
      expect(await repo().changeMemberRole(alice, frankId, 'viewer')).toEqual({
        status: 'unchanged',
      });
      // A session that still claims a higher role is refused by the database.
      expect(await repo().changeMemberRole(frankAsAdmin, dave.userId, 'viewer')).toEqual({
        status: 'forbidden',
      });
      expect(await repo().changeMemberRole(alice, frankId, 'member')).toMatchObject({
        status: 'changed',
      });
    });

    it('refuses role changes by non-admins, forged or stale sessions, and unknown members', async () => {
      expect(await repo().changeMemberRole(dave, frankId, 'admin')).toEqual({
        status: 'forbidden',
      });
      expect(await repo().changeMemberRole(demoted, frankId, 'admin')).toEqual({
        status: 'forbidden',
      });
      expect(await repo().changeMemberRole(forged, frankId, 'admin')).toEqual({
        status: 'forbidden',
      });
      // IDOR: Bob is an admin, but of his own workspace, where Frank is not a member.
      expect(await repo().changeMemberRole(bob, frankId, 'admin')).toEqual({
        status: 'not_found',
      });
      expect(await repo().changeMemberRole(bob, alice.userId, 'viewer')).toEqual({
        status: 'not_found',
      });
      expect(await roleOf(frankId)).toBe('member');
      expect(await roleOf(alice.userId)).toBe('admin');
    });

    it('never leaves a workspace without an unblocked admin', async () => {
      expect(await repo().changeMemberRole(alice, alice.userId, 'member')).toEqual({
        status: 'last_admin',
      });
      expect(await repo().changeMemberRole(alice, frankId, 'admin')).toMatchObject({
        status: 'changed',
      });
      // A blocked admin does not count.
      expect(await repo().setMemberBlocked(alice, frankId, true)).toEqual({ status: 'blocked' });
      expect(await repo().changeMemberRole(alice, alice.userId, 'member')).toEqual({
        status: 'last_admin',
      });
      expect(await repo().setMemberBlocked(alice, frankId, false)).toEqual({
        status: 'unblocked',
      });
      // With Frank as a second admin, Alice may step down, and Frank may make her admin again.
      expect(await repo().changeMemberRole(alice, alice.userId, 'member')).toMatchObject({
        status: 'changed',
      });
      expect(await repo().changeMemberRole(frankAsAdmin, alice.userId, 'admin')).toMatchObject({
        status: 'changed',
      });
      expect(await repo().changeMemberRole(alice, frankId, 'member')).toMatchObject({
        status: 'changed',
      });
    });

    it('a blocked member is refused by every repository until unblocked', async () => {
      expect(await repo().setMemberBlocked(alice, frankId, true)).toEqual({ status: 'blocked' });
      const [raw] = await db.query(sql`
        SELECT blocked_by FROM members WHERE workspace_id = ${aliceWs} AND user_id = ${frankId}`);
      expect(raw).toEqual({ blocked_by: alice.userId });
      expect((await repo().listMembers(alice)).find((m) => m.userId === frankId)).toMatchObject({
        blocked: true,
      });
      expect(await repo().getWorkspace(frank)).toBeNull();
      expect(await repo().listMembers(frank)).toEqual([]);
      expect(await createWorkbookRepository(db).loadWorkbook(frank, SEED_WORKBOOK.id)).toBeNull();
      expect(await createIdempotencyRepository(db).claimIdempotencyKey(frank, key0, hash0)).toEqual(
        { status: 'forbidden' },
      );
      expect(await repo().setMemberBlocked(alice, frankId, true)).toEqual({ status: 'unchanged' });
      expect(await repo().setMemberBlocked(alice, frankId, false)).toEqual({
        status: 'unblocked',
      });
      expect(await repo().getWorkspace(frank)).not.toBeNull();
      const [cleared] = await db.query(sql`
        SELECT blocked_at, blocked_by FROM members
        WHERE workspace_id = ${aliceWs} AND user_id = ${frankId}`);
      expect(cleared).toEqual({ blocked_at: null, blocked_by: null });
    });

    it('refuses blocking oneself, by non-admins, forged sessions and across workspaces', async () => {
      expect(await repo().setMemberBlocked(alice, alice.userId, true)).toEqual({ status: 'self' });
      expect(await repo().setMemberBlocked(dave, frankId, true)).toEqual({ status: 'forbidden' });
      expect(await repo().setMemberBlocked(demoted, frankId, true)).toEqual({
        status: 'forbidden',
      });
      expect(await repo().setMemberBlocked(forged, frankId, true)).toEqual({
        status: 'forbidden',
      });
      expect(await repo().setMemberBlocked(bob, frankId, true)).toEqual({ status: 'not_found' });
      expect(await repo().setMemberBlocked(bob, alice.userId, true)).toEqual({
        status: 'not_found',
      });
      expect(await repo().getWorkspace(frank)).not.toBeNull();
      expect(await repo().getWorkspace(alice)).not.toBeNull();
    });

    it('a blocked admin cannot act as admin', async () => {
      await repo().changeMemberRole(alice, frankId, 'admin');
      await repo().setMemberBlocked(alice, frankId, true);
      expect(await repo().setMemberBlocked(frankAsAdmin, dave.userId, true)).toEqual({
        status: 'forbidden',
      });
      expect(await repo().changeMemberRole(frankAsAdmin, dave.userId, 'viewer')).toEqual({
        status: 'forbidden',
      });
      expect(await repo().setMemberBlocked(frankAsAdmin, alice.userId, true)).toEqual({
        status: 'forbidden',
      });
      await repo().setMemberBlocked(alice, frankId, false);
      await repo().changeMemberRole(alice, frankId, 'member');
      expect(await roleOf(dave.userId)).toBe('member');
    });
  });

  describe('sign-in and sessions', () => {
    const auth = () => createAuthRepository(db);
    const workspaces = () => createWorkspaceRepository(db);
    const identity = {
      userId: UserId.parse('test-gina'),
      email: 'Gina@Example.com',
      displayName: '  Gina  ',
      personalWorkspaceId: WorkspaceId.parse('test-gina-ws'),
    };
    const sessionHash = (n: number) => n.toString(16).padStart(64, '0');

    it('creates the user and a personal workspace (as admin) on first login only', async () => {
      const first = await auth().signIn(identity);
      const actor: Actor = {
        userId: identity.userId,
        workspaceId: identity.personalWorkspaceId,
        role: 'admin',
      };
      expect(first).toEqual({ status: 'signed_in', actor, firstLogin: true });
      expect(await workspaces().getCurrentUser(actor)).toEqual({
        id: identity.userId,
        email: 'gina@example.com',
        displayName: 'Gina',
      });
      expect(await workspaces().getWorkspace(actor)).toEqual({
        id: identity.personalWorkspaceId,
        name: 'Gina',
      });
      const again = await auth().signIn({
        ...identity,
        personalWorkspaceId: WorkspaceId.parse('test-gina-ws-2'),
      });
      expect(again).toEqual({ status: 'signed_in', actor, firstLogin: false });
      const [count] = await db.query(sql`
        SELECT count(*)::int AS n FROM workspaces WHERE id LIKE 'test-gina-ws%'`);
      expect(count).toEqual({ n: 1 });
    });

    it('names the workspace after the email when there is no display name', async () => {
      const result = await auth().signIn({
        userId: UserId.parse('test-hal'),
        email: 'hal@example.com',
        displayName: ' ',
        personalWorkspaceId: WorkspaceId.parse('test-hal-ws'),
      });
      expect(result.status).toBe('signed_in');
      if (result.status !== 'signed_in') return;
      expect(await workspaces().getWorkspace(result.actor)).toMatchObject({
        name: 'hal@example.com',
      });
    });

    it('refuses an email address that belongs to another account, creating nothing', async () => {
      expect(
        await auth().signIn({
          userId: UserId.parse('test-impostor'),
          email: 'ALICE@example.com',
          displayName: 'Not Alice',
          personalWorkspaceId: WorkspaceId.parse('test-impostor-ws'),
        }),
      ).toEqual({ status: 'email_taken' });
      const rows = await db.query(sql`
        SELECT id FROM users WHERE id = 'test-impostor'
        UNION ALL SELECT id FROM workspaces WHERE id = 'test-impostor-ws'`);
      expect(rows).toEqual([]);
    });

    it('signs into an unblocked workspace, and refuses a user blocked everywhere', async () => {
      // Carol is a viewer in Alice's workspace and has no other membership.
      expect(await auth().signIn(seededIdentity(carol.userId, 'carol@example.com'))).toEqual({
        status: 'signed_in',
        actor: carol,
        firstLogin: false,
      });
      await workspaces().setMemberBlocked(alice, carol.userId, true);
      expect(await auth().signIn(seededIdentity(carol.userId, 'carol@example.com'))).toEqual({
        status: 'blocked',
        actor: carol,
      });
      await workspaces().setMemberBlocked(alice, carol.userId, false);
    });

    it('gives a user removed from every workspace a new personal workspace', async () => {
      await db.query(sql`DELETE FROM members WHERE user_id = 'test-hal'`);
      const result = await auth().signIn({
        userId: UserId.parse('test-hal'),
        email: 'hal@example.com',
        displayName: 'Hal',
        personalWorkspaceId: WorkspaceId.parse('test-hal-ws-2'),
      });
      expect(result).toEqual({
        status: 'signed_in',
        actor: {
          userId: UserId.parse('test-hal'),
          workspaceId: WorkspaceId.parse('test-hal-ws-2'),
          role: 'admin',
        },
        firstLogin: false,
      });
    });

    it('finds a session with the role the database holds now', async () => {
      expect(await auth().createSession(sessionHash(1), dave, 60)).toBe(true);
      expect(await auth().findSession(sessionHash(1))).toEqual({ status: 'active', actor: dave });
      await workspaces().changeMemberRole(alice, dave.userId, 'viewer');
      expect(await auth().findSession(sessionHash(1))).toEqual({
        status: 'active',
        actor: { ...dave, role: 'viewer' },
      });
      await workspaces().changeMemberRole(alice, dave.userId, 'member');
    });

    it('blocking ends the member sessions; a block set otherwise is still reported', async () => {
      expect(await auth().createSession(sessionHash(2), dave, 60)).toBe(true);
      await workspaces().setMemberBlocked(alice, dave.userId, true);
      expect(await auth().findSession(sessionHash(2))).toBeNull();
      expect(await auth().createSession(sessionHash(3), dave, 60)).toBe(false);
      await workspaces().setMemberBlocked(alice, dave.userId, false);

      expect(await auth().createSession(sessionHash(4), dave, 60)).toBe(true);
      await db.query(sql`
        UPDATE members SET blocked_at = now() WHERE workspace_id = ${aliceWs} AND user_id = ${dave.userId}`);
      expect(await auth().findSession(sessionHash(4))).toEqual({
        status: 'blocked',
        userId: dave.userId,
        workspaceId: aliceWs,
      });
      await db.query(sql`
        UPDATE members SET blocked_at = NULL WHERE workspace_id = ${aliceWs} AND user_id = ${dave.userId}`);
    });

    it('IDOR: no session for a workspace the user is not a member of', async () => {
      expect(await auth().createSession(sessionHash(5), forged, 60)).toBe(false);
      expect(await auth().findSession(sessionHash(5))).toBeNull();
    });

    it('ignores expired and unknown sessions, and removes expired ones on the next sign-in', async () => {
      expect(await auth().createSession(sessionHash(6), alice, 60)).toBe(true);
      await db.query(sql`
        UPDATE sessions SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day'
        WHERE id = ${sessionHash(6)}`);
      expect(await auth().findSession(sessionHash(6))).toBeNull();
      expect(await auth().findSession(sessionHash(999))).toBeNull();
      expect(await auth().findSession('not-a-hash')).toBeNull();
      expect(await auth().createSession(sessionHash(7), alice, 60)).toBe(true);
      const ids = await db.query(sql`SELECT id FROM sessions WHERE user_id = ${alice.userId}`);
      expect(ids).toEqual([{ id: sessionHash(7) }]);
    });

    it('ends a session on logout, and when the membership is removed', async () => {
      await auth().deleteSession(sessionHash(7));
      expect(await auth().findSession(sessionHash(7))).toBeNull();
      await auth().deleteSession('not-a-hash');

      const hal: Actor = {
        userId: UserId.parse('test-hal'),
        workspaceId: WorkspaceId.parse('test-hal-ws-2'),
        role: 'admin',
      };
      expect(await auth().createSession(sessionHash(8), hal, 60)).toBe(true);
      await db.query(sql`DELETE FROM members WHERE user_id = 'test-hal'`);
      expect(await auth().findSession(sessionHash(8))).toBeNull();
      const [left] = await db.query(sql`
        SELECT count(*)::int AS n FROM sessions WHERE id = ${sessionHash(8)}`);
      expect(left).toEqual({ n: 0 });
    });

    it('stores only the hash and refuses invalid input', async () => {
      await expect(auth().createSession('raw-token', alice, 60)).rejects.toThrow();
      await expect(auth().createSession(sessionHash(9), alice, 0)).rejects.toThrow(RangeError);
      await expect(
        db.query(sql`
          INSERT INTO sessions (id, user_id, workspace_id, expires_at)
          VALUES ('RAW', ${alice.userId}, ${aliceWs}, now() + interval '1 hour')`),
      ).rejects.toThrow(/sessions_id_check/);
    });
  });

  describe('cell history', () => {
    const history = () => createCellHistoryRepository(db);
    const settings = {
      paused: false,
      triggerOnDependencyChange: true,
      webhookTrigger: false,
      historyEnabled: true,
    };
    let tracked: CellAddress;
    let untracked: CellAddress;
    const amount = (value: string): CellValue => ({
      type: 'currency',
      amount: value,
      currency: 'USD',
    });

    beforeAll(async () => {
      const base = freshWorkbook();
      const workbook = withCell(base, 'order-total-1', (c) => ({ ...c, settings }));
      await createWorkbookRepository(db).createWorkbook(alice, workbook);
      const at = (cellId: string): CellAddress => ({
        workbookId: workbook.id,
        tableId: TableId.parse('order'),
        cellId: CellId.parse(cellId),
      });
      tracked = at('order-total-1');
      untracked = at('order-total-2');
    });

    it('stores a value only when it changes', async () => {
      expect(await history().recordCellValue(alice, tracked, amount('1'))).toEqual({
        status: 'recorded',
      });
      expect(await history().recordCellValue(dave, tracked, amount('1'))).toEqual({
        status: 'skipped',
      });
      expect(await history().recordCellValue(alice, tracked, amount('2'))).toEqual({
        status: 'recorded',
      });
      expect(await history().recordCellValue(alice, tracked, amount('1'))).toEqual({
        status: 'recorded',
      });
      const entries = await history().listCellHistory(carol, tracked);
      expect(entries.map((e) => e.value)).toEqual([amount('1'), amount('2'), amount('1')]);
      expect(await history().listCellHistory(carol, tracked, 1)).toHaveLength(1);
    });

    it('stores nothing for cells without historyEnabled or without a schema', async () => {
      expect(await history().recordCellValue(alice, untracked, amount('9'))).toEqual({
        status: 'skipped',
      });
      const noSchema = { ...untracked, cellId: CellId.parse('order-item-1') };
      expect(await history().recordCellValue(alice, noSchema, text('x'))).toEqual({
        status: 'skipped',
      });
      expect(await history().listCellHistory(alice, untracked)).toEqual([]);
    });

    it('IDOR: another workspace can neither write nor read the history', async () => {
      expect(await history().recordCellValue(bob, tracked, amount('666'))).toEqual({
        status: 'skipped',
      });
      expect(await history().recordCellValue(forged, tracked, amount('666'))).toEqual({
        status: 'skipped',
      });
      expect(await history().recordCellValue(carol, tracked, amount('666'))).toEqual({
        status: 'forbidden',
      });
      expect(await history().listCellHistory(bob, tracked)).toEqual([]);
      expect(await history().listCellHistory(forged, tracked)).toEqual([]);
      const values = (await history().listCellHistory(alice, tracked)).map((e) => e.value);
      expect(values).not.toContainEqual(amount('666'));
    });

    it('thins old entries to one per cell and period, and deletes them after a year', async () => {
      const now = new Date();
      const hourStart = (daysAgo: number) => {
        const at = new Date(now.getTime() - daysAgo * 86_400_000);
        at.setUTCMinutes(0, 0, 0);
        return at;
      };
      const minutesAfter = (start: Date, minutes: number) =>
        new Date(start.getTime() + minutes * 60_000);
      const old = hourStart(40);
      const recent = hourStart(5);
      const rows: [Date, string][] = [
        [hourStart(400), '1'],
        [minutesAfter(old, 5), '2'],
        [minutesAfter(old, 20), '3'],
        [minutesAfter(old, 50), '4'],
        [minutesAfter(old, 70), '5'],
        [minutesAfter(recent, 5), '6'],
        [minutesAfter(recent, 10), '7'],
      ];
      for (const [at, value] of rows) {
        await db.query(sql`
          INSERT INTO cell_history (workspace_id, workbook_id, table_id, cell_id, value, recorded_at)
          VALUES (${aliceWs}, ${untracked.workbookId}, ${untracked.tableId}, ${untracked.cellId},
            ${JSON.stringify(amount(value))}::jsonb, ${at})`);
      }
      const deleted = await createWorkerRepository(db).deleteExpiredLogs(now);
      expect(deleted.cellHistoryExpired).toBeGreaterThanOrEqual(1);
      expect(deleted.cellHistoryDownsampled).toBeGreaterThanOrEqual(2);
      const left = await history().listCellHistory(alice, untracked);
      expect(left.map((e) => e.value)).toEqual(['7', '6', '5', '4'].map(amount));
    });
  });

  describe('secrets', () => {
    const secrets = () => createSecretRepository(db);
    const id = SecretRef.parse('test-secret');
    const sealed = {
      keyVersion: 1,
      iv: new Uint8Array(12).fill(7),
      ciphertext: new Uint8Array([1, 2, 3]),
      authTag: new Uint8Array(16).fill(9),
    };

    it('stores and returns sealed bytes; lists names only', async () => {
      expect(await secrets().putSecret(alice, { id, name: 'API key', sealed })).toEqual({
        status: 'saved',
      });
      const got = await secrets().getSealedSecret(alice, id);
      expect(got?.keyVersion).toBe(1);
      expect([...(got?.ciphertext ?? [])]).toEqual([1, 2, 3]);
      expect([...(got?.iv ?? [])]).toEqual([...sealed.iv]);
      expect([...(got?.authTag ?? [])]).toEqual([...sealed.authTag]);
      const listed = await secrets().listSecrets(carol);
      expect(listed.map((s) => Object.keys(s).sort())).toEqual([
        ['createdAt', 'id', 'keyVersion', 'lastUsedAt', 'name', 'updatedAt'],
      ]);
    });

    it('refuses a second secret with the same name, and writes by non-admins', async () => {
      const other = SecretRef.parse('test-secret-2');
      expect(await secrets().putSecret(alice, { id: other, name: 'API key', sealed })).toEqual({
        status: 'name_taken',
      });
      expect(await secrets().putSecret(dave, { id: other, name: 'Other', sealed })).toEqual({
        status: 'forbidden',
      });
      expect(await secrets().putSecret(demoted, { id: other, name: 'Other', sealed })).toEqual({
        status: 'forbidden',
      });
    });

    it('IDOR: another workspace cannot read, list or overwrite it', async () => {
      expect(await secrets().getSealedSecret(bob, id)).toBeNull();
      expect(await secrets().getSealedSecret(forged, id)).toBeNull();
      expect(await secrets().listSecrets(bob)).toEqual([]);
      expect(await secrets().listSecrets(forged)).toEqual([]);
      expect(await secrets().putSecret(forged, { id, name: 'Mine', sealed })).toEqual({
        status: 'forbidden',
      });
      // Bob may use the same id in his own workspace: it is a different secret.
      expect(await secrets().putSecret(bob, { id, name: 'Bob key', sealed })).toEqual({
        status: 'saved',
      });
      expect((await secrets().listSecrets(alice)).map((s) => s.name)).toEqual(['API key']);
    });

    it('creates without overwriting, replaces the value and deletes', async () => {
      const created = SecretRef.parse('test-secret-created');
      const first = await secrets().createSecret(alice, { id: created, name: 'Created', sealed });
      expect(first.status).toBe('created');
      const other = { ...sealed, ciphertext: new Uint8Array([9, 9]) };
      const again = await secrets().createSecret(alice, {
        id: created,
        name: 'Other',
        sealed: other,
      });
      expect(again).toMatchObject({ status: 'id_taken', secret: { name: 'Created' } });
      expect([...((await secrets().getSealedSecret(alice, created))?.ciphertext ?? [])]).toEqual([
        1, 2, 3,
      ]);
      expect(
        await secrets().createSecret(alice, {
          id: SecretRef.parse('test-secret-dup'),
          name: 'Created',
          sealed,
        }),
      ).toEqual({ status: 'name_taken' });

      const replaced = await secrets().replaceSecretValue(alice, created, {
        ...other,
        keyVersion: 2,
      });
      expect(replaced).toMatchObject({ status: 'replaced', secret: { keyVersion: 2 } });
      expect([...((await secrets().getSealedSecret(alice, created))?.ciphertext ?? [])]).toEqual([
        9, 9,
      ]);
      expect(await secrets().deleteSecret(alice, created)).toEqual({
        status: 'deleted',
        name: 'Created',
      });
      expect(await secrets().getSealedSecret(alice, created)).toBeNull();
      expect(await secrets().deleteSecret(alice, created)).toEqual({ status: 'not_found' });
      expect(await secrets().replaceSecretValue(alice, created, sealed)).toEqual({
        status: 'not_found',
      });
    });

    it('IDOR: another workspace and non-admins cannot replace, delete or mark it', async () => {
      expect(await secrets().replaceSecretValue(forged, id, sealed)).toEqual({
        status: 'not_found',
      });
      expect(await secrets().deleteSecret(forged, id)).toEqual({ status: 'not_found' });
      expect(await secrets().replaceSecretValue(demoted, id, sealed)).toEqual({
        status: 'forbidden',
      });
      expect(await secrets().deleteSecret(demoted, id)).toEqual({ status: 'forbidden' });
      expect(await secrets().markSecretUsed(forged, id)).toBe(false);
      expect(await secrets().getSecretInfo(forged, id)).toBeNull();
      expect((await secrets().getSecretInfo(alice, id))?.lastUsedAt).toBeNull();
      expect(await secrets().getSealedSecret(alice, id)).not.toBeNull();
    });

    it('notes the last use', async () => {
      expect(await secrets().markSecretUsed(carol, id)).toBe(true);
      expect((await secrets().getSecretInfo(alice, id))?.lastUsedAt).toBeInstanceOf(Date);
    });

    it('finds the secretRefs that are not secrets of the workspace', async () => {
      const unknown = SecretRef.parse('test-secret-unknown');
      expect(await secrets().missingSecretRefs(alice, [id, unknown, id])).toEqual([unknown]);
      expect(await secrets().missingSecretRefs(carol, [id])).toEqual([]);
      // Bob has a secret with the same id, but Alice's workspace is not his: all missing.
      expect(await secrets().missingSecretRefs(forged, [id])).toEqual([id]);
      expect(await secrets().missingSecretRefs(alice, [])).toEqual([]);
    });

    it('rotation: lists outdated secrets across workspaces and reseals only unchanged ones', async () => {
      const rotation = createSecretRotationRepository(db);
      const outdated = await rotation.listOutdatedSecrets(99, 100, null);
      const ours = outdated.filter((s) => s.id === id);
      expect(ours.map((s) => s.workspaceId).sort()).toEqual([aliceWs, bob.workspaceId].sort());
      const [first] = outdated;
      if (first === undefined) throw new Error('expected an outdated secret');
      const page = await rotation.listOutdatedSecrets(99, 100, first);
      expect(page).toHaveLength(outdated.length - 1);

      const target = { workspaceId: aliceWs, id };
      const newer = { ...sealed, keyVersion: 99 };
      expect(await rotation.resealSecret(target, 7, newer)).toBe(false);
      expect(await rotation.resealSecret(target, 1, newer)).toBe(true);
      expect(await rotation.resealSecret(target, 1, newer)).toBe(false);
      expect((await secrets().getSealedSecret(alice, id))?.keyVersion).toBe(99);
      expect((await rotation.countSecretsByKeyVersion()).get(99)).toBe(1);
      const events = await createSecurityLogRepository(db).listSecurityEvents(alice);
      expect(events.find((e) => e.event === 'secret.rotated')?.detail).toEqual({
        ref: id,
        fromVersion: 1,
        toVersion: 99,
      });
    });
  });

  describe('request log', () => {
    const log = () => createRequestLogRepository(db);

    it('stores host and path only', async () => {
      expect(
        await log().logRequest(dave, {
          method: 'get',
          url: 'https://someone:hunter2@api.example.com:8443/v1/rates?apikey=k3y#frag',
          status: 200,
          durationMs: 12.6,
        }),
      ).toBe(true);
      const [raw] = await db.query(sql`
        SELECT row_to_json(r)::text AS row FROM request_log r ORDER BY id DESC LIMIT 1`);
      const stored = String((raw as { row: string }).row);
      expect(stored).toContain('"host":"api.example.com:8443"');
      expect(stored).toContain('"path":"/v1/rates"');
      expect(stored).not.toMatch(/apikey|k3y|someone|hunter2|frag/);
      const [entry] = await log().listRequests(alice);
      expect(entry).toMatchObject({
        method: 'GET',
        host: 'api.example.com:8443',
        path: '/v1/rates',
        status: 200,
        durationMs: 13,
        errorCode: null,
      });
    });

    it('stores why a request failed, and only an error code there', async () => {
      expect(
        await log().logRequest(dave, {
          method: 'GET',
          url: 'https://169.254.169.254/latest/meta-data',
          errorCode: 'BLOCKED_ADDRESS',
        }),
      ).toBe(true);
      const [entry] = await log().listRequests(alice);
      expect(entry).toMatchObject({
        host: '169.254.169.254',
        status: null,
        errorCode: 'BLOCKED_ADDRESS',
      });
      await expect(
        log().logRequest(dave, {
          method: 'GET',
          url: 'https://x.example',
          errorCode: 'secret value',
        }),
      ).rejects.toThrow(/Invalid error code/);
      await expect(
        db.query(sql`
          INSERT INTO request_log (workspace_id, method, host, path, error_code)
          VALUES (${aliceWs}, 'GET', 'example.com', '/x', 'token=abc')`),
      ).rejects.toThrow(/request_log_error_code_check/);
    });

    it('IDOR: nothing is logged for, or shown to, another workspace', async () => {
      expect(await log().logRequest(forged, { method: 'GET', url: 'https://x.example' })).toBe(
        false,
      );
      expect(await log().listRequests(bob)).toEqual([]);
      expect(await log().listRequests(forged)).toEqual([]);
      expect(await log().listRequests(demoted)).toEqual([]);
    });
  });

  describe('AI chat history', () => {
    const chat = () => createAiChatRepository(db);
    let cell: CellAddress;
    let noSchema: CellAddress;
    const ask = (text: string) => [{ role: 'user' as const, text, fixes: [] }];

    beforeAll(async () => {
      const workbook = freshWorkbook();
      await createWorkbookRepository(db).createWorkbook(alice, workbook);
      const at = (cellId: string): CellAddress => ({
        workbookId: workbook.id,
        tableId: TableId.parse('order'),
        cellId: CellId.parse(cellId),
      });
      cell = at('order-total-1');
      noSchema = at('order-item-1');
    });

    it('keeps each member own conversation about a cell, oldest first', async () => {
      const stored = await chat().appendCellChat(dave, cell, [
        { role: 'user', text: 'Why does it fail?', fixes: [] },
        {
          role: 'assistant',
          text: 'The price is text.',
          fixes: [{ summary: 'Convert it', schema: { schemaVersion: 1, nodes: [], edges: [] } }],
        },
      ]);
      expect(stored?.map((m) => m.role)).toEqual(['user', 'assistant']);
      // A viewer may ask too: the chat is theirs, not the workbook's.
      expect(await chat().appendCellChat(carol, cell, ask('Mine'))).toHaveLength(1);
      const daves = await chat().listCellChat(dave, cell);
      expect(daves.map((m) => m.text)).toEqual(['Why does it fail?', 'The price is text.']);
      expect(daves[1]?.fixes[0]?.summary).toBe('Convert it');
      expect((await chat().listCellChat(carol, cell)).map((m) => m.text)).toEqual(['Mine']);
      expect(await chat().listCellChat(alice, cell)).toEqual([]);
    });

    it('stores nothing for a cell without a schema', async () => {
      expect(await chat().appendCellChat(alice, noSchema, ask('Why?'))).toBeNull();
    });

    it('IDOR: another workspace neither reads, writes nor deletes a chat', async () => {
      expect(await chat().appendCellChat(bob, cell, ask('Leak?'))).toBeNull();
      expect(await chat().appendCellChat(forged, cell, ask('Leak?'))).toBeNull();
      expect(await chat().listCellChat(forged, cell)).toEqual([]);
      expect(await chat().deleteCellChat(bob, cell)).toBe(0);
      expect(await chat().deleteCellChat(forged, cell)).toBe(0);
      expect(await chat().listCellChat(dave, cell)).toHaveLength(2);
    });

    it('keeps only the newest messages of a conversation', async () => {
      const many = Array.from({ length: maxAiChatMessagesPerCell + 5 }, (_, i) => ({
        role: 'user' as const,
        text: `q${String(i)}`,
        fixes: [],
      }));
      await chat().appendCellChat(alice, cell, many);
      const kept = await chat().listCellChat(alice, cell);
      expect(kept).toHaveLength(maxAiChatMessagesPerCell);
      expect(kept.at(-1)?.text).toBe(`q${String(maxAiChatMessagesPerCell + 4)}`);
      expect(kept[0]?.text).toBe('q5');
    });

    it('deletes only the member own conversation', async () => {
      expect(await chat().deleteCellChat(carol, cell)).toBe(1);
      expect(await chat().listCellChat(carol, cell)).toEqual([]);
      expect(await chat().listCellChat(dave, cell)).toHaveLength(2);
    });

    it('goes with a deleted workbook or the cell schema', async () => {
      await db.query(sql`
        UPDATE workbooks SET deleted_at = now() WHERE id = ${cell.workbookId}`);
      expect(await chat().listCellChat(dave, cell)).toEqual([]);
      expect(await chat().appendCellChat(dave, cell, ask('Still?'))).toBeNull();
      await db.query(sql`
        UPDATE workbooks SET deleted_at = NULL WHERE id = ${cell.workbookId}`);
      await db.query(sql`
        DELETE FROM cell_schemas WHERE workbook_id = ${cell.workbookId} AND cell_id = ${cell.cellId}`);
      const [left] = await db.query(sql`
        SELECT count(*)::int AS n FROM ai_chat_messages WHERE workbook_id = ${cell.workbookId}`);
      expect(left).toEqual({ n: 0 });
    });
  });

  describe('product events', () => {
    const events = () => createProductEventRepository(db);
    const countOf = async (event: string): Promise<number> => {
      const [row] = await db.query(sql`
        SELECT count(*)::int AS n FROM product_events
        WHERE workspace_id = ${aliceWs} AND event = ${event}`);
      return (row as { n: number }).n;
    };
    let workbookId: Workbook['id'];

    beforeAll(async () => {
      const workbook = freshWorkbook();
      await createWorkbookRepository(db).createWorkbook(alice, workbook);
      workbookId = workbook.id;
    });

    it('records the first_* events once per workspace and workbook_created every time', async () => {
      expect(await events().recordProductEvent(dave, 'first_schema_saved', workbookId)).toBe(true);
      expect(await events().recordProductEvent(alice, 'first_schema_saved', workbookId)).toBe(
        false,
      );
      expect(await countOf('first_schema_saved')).toBe(1);
      expect(await events().recordProductEvent(alice, 'workbook_created', workbookId)).toBe(true);
      expect(await events().recordProductEvent(alice, 'workbook_created', workbookId)).toBe(true);
      expect(await countOf('workbook_created')).toBe(2);
      const [row] = await db.query(sql`
        SELECT user_id, workbook_id FROM product_events
        WHERE workspace_id = ${aliceWs} AND event = 'first_schema_saved'`);
      expect(row).toEqual({ user_id: dave.userId, workbook_id: workbookId });
    });

    it('records signup once per user', async () => {
      expect(await events().recordProductEvent(carol, 'signup')).toBe(true);
      expect(await events().recordProductEvent(carol, 'signup')).toBe(false);
      expect(await countOf('signup')).toBe(1);
    });

    it('IDOR: never records for another workspace, a forged session or a foreign workbook', async () => {
      expect(await events().recordProductEvent(forged, 'first_live_cell', workbookId)).toBe(false);
      expect(await events().recordProductEvent(bob, 'first_live_cell', workbookId)).toBe(false);
      expect(await countOf('first_live_cell')).toBe(0);
      const [bobs] = await db.query(sql`
        SELECT count(*)::int AS n FROM product_events WHERE workspace_id = ${bob.workspaceId}`);
      expect(bobs).toEqual({ n: 0 });
    });

    it('skips a deleted workbook and a blocked member', async () => {
      await db.query(sql`UPDATE workbooks SET deleted_at = now() WHERE id = ${workbookId}`);
      expect(await events().recordProductEvent(alice, 'first_public_link', workbookId)).toBe(false);
      await db.query(sql`UPDATE workbooks SET deleted_at = NULL WHERE id = ${workbookId}`);
      await db.query(sql`
        UPDATE members SET blocked_at = now() WHERE workspace_id = ${aliceWs} AND user_id = ${dave.userId}`);
      try {
        expect(await events().recordProductEvent(dave, 'first_public_link', workbookId)).toBe(
          false,
        );
      } finally {
        await db.query(sql`
          UPDATE members SET blocked_at = NULL WHERE workspace_id = ${aliceWs} AND user_id = ${dave.userId}`);
      }
      expect(await events().recordProductEvent(dave, 'first_public_link', workbookId)).toBe(true);
    });

    it('keeps only the five known events, even if code tried another', async () => {
      await expect(
        db.query(sql`
          INSERT INTO product_events (workspace_id, event) VALUES (${aliceWs}, 'page_view')`),
      ).rejects.toThrow(/product_events_event_check/);
    });
  });

  describe('AI settings and token usage', () => {
    const ai = () => createAiRepository(db);

    it('keeps sample values off by default; only admins of the workspace turn them on', async () => {
      expect(await ai().getAiSettings(alice)).toEqual({ includeSampleValues: false });
      expect(await ai().setAiSettings(dave, { includeSampleValues: true })).toEqual({
        status: 'forbidden',
      });
      expect(await ai().setAiSettings(demoted, { includeSampleValues: true })).toEqual({
        status: 'forbidden',
      });
      expect(await ai().setAiSettings(alice, { includeSampleValues: true })).toEqual({
        status: 'saved',
        settings: { includeSampleValues: true },
      });
      expect(await ai().getAiSettings(carol)).toEqual({ includeSampleValues: true });
      // Bob's own workspace is untouched.
      expect(await ai().getAiSettings(bob)).toEqual({ includeSampleValues: false });
      expect(await ai().setAiSettings(alice, { includeSampleValues: false })).toEqual({
        status: 'saved',
        settings: { includeSampleValues: false },
      });
    });

    it('IDOR: a forged session neither reads nor changes another workspace settings', async () => {
      expect(await ai().getAiSettings(forged)).toBeNull();
      expect(await ai().setAiSettings(forged, { includeSampleValues: true })).toEqual({
        status: 'forbidden',
      });
      expect(await ai().getAiSettings(alice)).toEqual({ includeSampleValues: false });
    });

    it('meters tokens per member and day, and totals the whole service', async () => {
      const day = '2031-03-01';
      expect(await ai().serviceAiTokens(day)).toBe(0);
      await ai().recordAiUsage(alice, day, { input: 100, output: 20 });
      await ai().recordAiUsage(alice, day, { input: 5, output: 1 });
      await ai().recordAiUsage(carol, day, { input: 7, output: 3 });
      await ai().recordAiUsage(bob, day, { input: 50, output: 50 });
      await ai().recordAiUsage(alice, '2031-03-02', { input: 9, output: 9 });
      expect(await ai().getAiUsage(alice, day)).toEqual({ input: 105, output: 21 });
      expect(await ai().getAiUsage(carol, day)).toEqual({ input: 7, output: 3 });
      expect(await ai().getAiUsage(bob, day)).toEqual({ input: 50, output: 50 });
      expect(await ai().serviceAiTokens(day)).toBe(236);
      expect(await ai().serviceAiTokens('2031-03-02')).toBe(18);
      const [calls] = await db.query(sql`
        SELECT calls FROM ai_usage WHERE user_id = ${alice.userId} AND day = ${day}::date`);
      expect(calls).toEqual({ calls: 2 });
    });

    it('IDOR: a forged session reads no usage, but its tokens still count for the service', async () => {
      const day = '2031-04-01';
      await ai().recordAiUsage(forged, day, { input: 10, output: 10 });
      expect(await ai().getAiUsage(forged, day)).toEqual({ input: 0, output: 0 });
      expect(await ai().getAiUsage(bob, day)).toEqual({ input: 0, output: 0 });
      expect(await ai().serviceAiTokens(day)).toBe(20);
    });

    it('refuses negative token counts in the database too', async () => {
      await expect(
        db.query(sql`INSERT INTO ai_daily_usage (day, tokens) VALUES ('2031-05-01', -1)`),
      ).rejects.toThrow(/check/);
    });
  });

  describe('security log', () => {
    const log = () => createSecurityLogRepository(db);

    it('records events in the actor workspace, redacting secrets in details', async () => {
      await log().logSecurityEvent(alice, 'secret.changed', { name: 'API key', token: 'abc123' });
      const [event] = await log().listSecurityEvents(alice);
      expect(event).toMatchObject({
        event: 'secret.changed',
        userId: alice.userId,
        detail: { name: 'API key', token: '[REDACTED]' },
      });
    });

    it('IDOR: a forged workspace event is kept, but not in that workspace log', async () => {
      await log().logSecurityEvent(forged, 'access.denied', { reason: 'forged' });
      const [raw] = await db.query(sql`
        SELECT workspace_id, user_id FROM security_log WHERE event = 'access.denied'`);
      expect(raw).toEqual({ workspace_id: null, user_id: bob.userId });
      const events = await log().listSecurityEvents(alice);
      expect(events.map((e) => e.event)).not.toContain('access.denied');
      expect(await log().listSecurityEvents(forged)).toEqual([]);
      expect(await log().listSecurityEvents(carol)).toEqual([]);
    });

    it('refuses an invalid event name', async () => {
      await expect(log().logSecurityEvent(alice, 'Bad Event')).rejects.toThrow();
    });
  });

  describe('idempotency keys', () => {
    const repo = () => createIdempotencyRepository(db);
    const key = IdempotencyKey.parse('test-key-0123456789');
    const hash = 'b'.repeat(64);

    it('claims a key once, then replays the stored response', async () => {
      expect(await repo().claimIdempotencyKey(alice, key, hash)).toEqual({ status: 'claimed' });
      expect(await repo().claimIdempotencyKey(alice, key, hash)).toEqual({
        status: 'in_progress',
      });
      expect(await repo().completeIdempotencyKey(alice, key, { status: 201, body: { a: 1 } })).toBe(
        true,
      );
      expect(await repo().completeIdempotencyKey(alice, key, { status: 500, body: {} })).toBe(
        false,
      );
      expect(await repo().claimIdempotencyKey(alice, key, hash)).toEqual({
        status: 'completed',
        responseStatus: 201,
        body: { a: 1 },
      });
      expect(await repo().claimIdempotencyKey(alice, key, 'c'.repeat(64))).toEqual({
        status: 'mismatch',
      });
    });

    it('releases an open claim so a retry runs again, but never a completed one', async () => {
      const open = IdempotencyKey.parse('test-key-release-open');
      expect(await repo().claimIdempotencyKey(alice, open, hash)).toEqual({ status: 'claimed' });
      expect(await repo().releaseIdempotencyKey(forged, open)).toBe(false);
      expect(await repo().releaseIdempotencyKey(alice, open)).toBe(true);
      expect(await repo().claimIdempotencyKey(alice, open, hash)).toEqual({ status: 'claimed' });
      await repo().completeIdempotencyKey(alice, open, { status: 200, body: { done: true } });
      expect(await repo().releaseIdempotencyKey(alice, open)).toBe(false);
      expect(await repo().claimIdempotencyKey(alice, open, hash)).toMatchObject({
        status: 'completed',
      });
    });

    it('IDOR: keys are per user and workspace', async () => {
      expect(await repo().claimIdempotencyKey(forged, key, hash)).toEqual({ status: 'forbidden' });
      expect(await repo().completeIdempotencyKey(forged, key, { status: 200, body: {} })).toBe(
        false,
      );
      expect(await repo().claimIdempotencyKey(dave, key, hash)).toEqual({ status: 'claimed' });
      expect(await repo().claimIdempotencyKey(bob, key, hash)).toEqual({ status: 'claimed' });
    });

    it('IDOR: a removed member no longer sees their own keys', async () => {
      const erin: Actor = {
        userId: UserId.parse('test-erin'),
        workspaceId: aliceWs,
        role: 'member',
      };
      await db.query(sql`
        INSERT INTO users (id, email, display_name) VALUES ('test-erin', 'erin@example.com', 'Erin')`);
      await db.query(sql`
        INSERT INTO members (workspace_id, user_id, role) VALUES (${aliceWs}, 'test-erin', 'member')`);
      expect(await repo().claimIdempotencyKey(erin, key, hash)).toEqual({ status: 'claimed' });
      await db.query(sql`DELETE FROM members WHERE user_id = 'test-erin'`);
      expect(await repo().claimIdempotencyKey(erin, key, hash)).toEqual({ status: 'forbidden' });
      expect(await repo().completeIdempotencyKey(erin, key, { status: 200, body: {} })).toBe(false);
    });
  });

  describe('scripts', () => {
    it('migrate and seed run against the database and report what they did', async () => {
      const lines: string[] = [];
      const ctx = {
        env: { DATABASE_URL: url },
        io: {
          writeError: (line: string) => {
            lines.push(line);
          },
          exit: (code: number): never => {
            throw new Error(`exit ${String(code)}`);
          },
        },
        logger: createLogger({
          name: 'test',
          destination: {
            write: (line) => {
              lines.push(line);
            },
          },
        }),
      };
      await migrateScript(ctx);
      await seedScript(ctx);
      expect(lines.join('\n')).toContain('database up to date');
      expect(lines.join('\n')).toContain('seed data in place');
      expect(lines.join('\n')).not.toContain(new URL(url).password || 'no-password-set');
    });
  });

  describe('migrations down', () => {
    it('can revert every migration and apply them again', async () => {
      const reverted = await runMigrations({
        databaseUrl: url,
        log: quietLog,
        direction: 'down',
        count: Infinity,
      });
      expect(reverted).toHaveLength(31);
      expect(await runMigrations({ databaseUrl: url, log: quietLog })).toHaveLength(31);
      await seedDatabase(db);
      expect(await createWorkbookRepository(db).loadWorkbook(alice, SEED_WORKBOOK.id)).toEqual(
        inStoredOrder(SEED_WORKBOOK),
      );
    });
  });
});
