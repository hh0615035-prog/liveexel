// Runs the migrations and every repository against a real PostgreSQL database, with access
// (IDOR) tests. Skipped unless TEST_DATABASE_URL is set; it then DELETES EVERYTHING in that
// database, so it refuses any database whose name does not end in "_test".
import {
  CellId,
  IdempotencyKey,
  SecretRef,
  TableId,
  UserId,
  Workbook,
  WorkbookId,
  type Cell,
  type CellValue,
} from '@livetables/contracts';
import { createLogger } from '@livetables/logger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor.js';
import { createDatabase, type Database, type Queryable } from './db/database.js';
import { sql, type SqlQuery } from './db/sql.js';
import { runMigrations } from './migrate.js';
import { createCellHistoryRepository, type CellAddress } from './repositories/cell-history.js';
import { createIdempotencyRepository } from './repositories/idempotency.js';
import { createRequestLogRepository } from './repositories/request-log.js';
import { createSecretRepository } from './repositories/secrets.js';
import { createSecurityLogRepository } from './repositories/security-log.js';
import { createWorkbookRepository } from './repositories/workbooks.js';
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
        'cell_history',
        'cell_schemas',
        'idempotency_keys',
        'members',
        'pgmigrations',
        'request_log',
        'secrets',
        'security_log',
        'tables',
        'users',
        'value_chunks',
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

      expect(saved).toEqual({
        status: 'saved',
        revision: 1,
        written: { header: false, tables: 0, chunks: 1, schemas: 0 },
      });
      const writes = statements.map((s) => /^\s*(\w+ \w+ \w+)/.exec(s.text)?.[1]);
      expect(writes).toEqual(['UPDATE workbooks w', 'INSERT INTO value_chunks']);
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
      expect(saved).toEqual({
        status: 'saved',
        revision: 1,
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
        ['id', 'keyVersion', 'name', 'updatedAt'],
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
      });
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
      expect(reverted).toHaveLength(12);
      expect(await runMigrations({ databaseUrl: url, log: quietLog })).toHaveLength(12);
      await seedDatabase(db);
      expect(await createWorkbookRepository(db).loadWorkbook(alice, SEED_WORKBOOK.id)).toEqual(
        inStoredOrder(SEED_WORKBOOK),
      );
    });
  });
});
