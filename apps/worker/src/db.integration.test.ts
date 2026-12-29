// The worker against a real PostgreSQL database: the server-core repositories and a real pg-boss
// queue, with a fake request pool instead of the network. Skipped unless TEST_DATABASE_URL is
// set. It applies pending migrations and adds rows with unique IDs; it never wipes anything.
// pg-boss keeps its jobs in its own schema (`pgboss`) of the same database.
import { randomUUID } from 'node:crypto';
import {
  CellId,
  TableId,
  UserId,
  WorkbookId,
  WorkspaceId,
  failuresBeforeUnavailable,
  type Workbook,
} from '@livetables/contracts';
import { createLogger } from '@livetables/logger';
import {
  createDatabase,
  createWorkbookRepository,
  createWorkerRepository,
  runMigrations,
  sql,
  type Actor,
  type Database,
} from '@livetables/server-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRunCellBatch } from './batch.js';
import { handleRunCellJob, type RunCellJob, type RunCellJobDeps } from './jobs.js';
import { pollOnce } from './poller.js';
import { createPgBossQueue } from './queue.js';
import type { RequestPool } from './request-pool.js';
import { RATE_URL, testWorkbook, valueOf } from './testing/workbook.js';

const url = process.env['TEST_DATABASE_URL'] ?? '';
const quietLog = { info: () => undefined, warn: () => undefined, error: () => undefined };
const run = randomUUID().slice(0, 8);
const logger = createLogger({ name: 'worker-test', level: 'silent' });

describe('in CI', () => {
  // GitHub Actions sets CI=true and starts a Postgres service: the tests below must not be skipped.
  it.runIf(process.env['CI'] === 'true')('has a test database', () => {
    expect(url).not.toBe('');
  });
});

const ratePool = (rate: number | null): RequestPool => ({
  fetch: (_actor, request) =>
    Promise.resolve(
      rate !== null && request.url === RATE_URL
        ? { ok: true, value: { type: 'json', value: rate } }
        : { ok: false, code: 'CONNECTION_FAILED' },
    ),
});

describe.skipIf(url === '')('worker with PostgreSQL', () => {
  let db: Database;
  const workspaceId = WorkspaceId.parse(`ws-${run}`);
  const admin: Actor = { userId: UserId.parse(`admin-${run}`), workspaceId, role: 'admin' };
  let n = 0;
  /** A fresh copy of the test workbook in this run's workspace. */
  const create = async (): Promise<Workbook> => {
    n += 1;
    const workbook = {
      ...testWorkbook(),
      id: WorkbookId.parse(`wb-${run}-${String(n)}`),
      workspaceId,
    };
    const created = await createWorkbookRepository(db).createWorkbook(admin, workbook, [
      { tableId: TableId.parse('rates'), cellId: CellId.parse('rate-1'), requestRun: true },
    ]);
    expect(created.status).toBe('created');
    return workbook;
  };
  const jobFor = (workbook: Workbook): RunCellJob => ({
    workspaceId,
    workbookId: workbook.id,
    tableId: TableId.parse('rates'),
    cellId: CellId.parse('rate-1'),
    revision: workbook.revision,
  });
  const depsWith = (pool: RequestPool, at: number): RunCellJobDeps => {
    const workbooks = createWorkbookRepository(db);
    return {
      store: {
        actorForWorkspace: createWorkerRepository(db).actorForWorkspace,
        loadWorkbookState: workbooks.loadWorkbookState,
        saveWorkbookParts: workbooks.saveWorkbookParts,
      },
      pool,
      now: () => at,
      generateId: randomUUID,
      enqueue: () => Promise.resolve(),
    };
  };

  beforeAll(async () => {
    const name = new URL(url).pathname.slice(1);
    if (!name.endsWith('_test')) throw new Error('TEST_DATABASE_URL must end in "_test"');
    await runMigrations({ databaseUrl: url, log: quietLog });
    db = createDatabase({ url });
    await db.query(sql`
      INSERT INTO users (id, email, display_name)
      VALUES (${admin.userId}, ${`admin-${run}@example.com`}, 'Admin')`);
    await db.query(sql`INSERT INTO workspaces (id, name) VALUES (${workspaceId}, 'Worker')`);
    await db.query(sql`
      INSERT INTO members (workspace_id, user_id, role) VALUES (${workspaceId}, ${admin.userId}, 'admin')`);
  });

  afterAll(async () => {
    await db.close();
  });

  it('polls a requested cell and runs it through the pg-boss queue', async () => {
    const workbook = await create();
    const queued: RunCellJob[] = [];
    await pollOnce({
      listRunnableCells: createWorkerRepository(db).listRunnableCells,
      enqueue: (job) => {
        queued.push(job);
        return Promise.resolve();
      },
      now: () => Date.now(),
      logger,
    });
    expect(queued.filter((job) => job.workbookId === workbook.id)).toEqual([jobFor(workbook)]);

    const queue = await createPgBossQueue(url, (error) => {
      throw error;
    });
    try {
      await queue.workRunCell((jobs) =>
        handleRunCellBatch(jobs, {
          ...depsWith(ratePool(9), Date.now()),
          createPool: () => ratePool(9),
          logger,
        }),
      );
      await queue.enqueueRunCell(jobFor(workbook));
      // The same key again is not queued twice.
      await queue.enqueueRunCell(jobFor(workbook));
      const deadline = Date.now() + 20_000;
      let stored: Workbook | null = null;
      while (Date.now() < deadline) {
        stored = await createWorkbookRepository(db).loadWorkbook(admin, workbook.id);
        if (stored !== null && JSON.stringify(valueOf(stored, 'rate-1')).includes('9')) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(stored === null ? undefined : valueOf(stored, 'rate-1')).toEqual({
        type: 'json',
        value: 9,
      });
      expect(stored?.revision).toBe(0);
    } finally {
      await queue.stop();
    }

    const values = await createWorkbookRepository(db).loadWorkbookValues(admin, workbook.id, 1);
    expect(values?.revision).toBe(0);
    expect(values?.cells.map((cell) => cell.cellId)).toEqual(['copy-1', 'rate-1']);
    const [history] = await db.query(sql`
      SELECT count(*)::int AS n FROM cell_history
      WHERE workbook_id = ${workbook.id} AND cell_id = 'rate-1'`);
    expect(history).toEqual({ n: 1 });
    // The run cleared the request: nothing is due for this workbook any more.
    const listed = await createWorkerRepository(db).listRunnableCells(10_000, null);
    expect(listed.filter((cell) => cell.workbookId === workbook.id)).toEqual([]);
  });

  it('keeps a run queued for later in pg-boss until its start time', async () => {
    const workbook = await create();
    const queue = await createPgBossQueue(url, (error) => {
      throw error;
    });
    const startAfter = new Date(Date.now() + 3_000);
    let handledAt: number | null = null;
    try {
      await queue.workRunCell((jobs) => {
        const ours = jobs.some((job) => JSON.stringify(job.data).includes(workbook.id));
        if (ours) handledAt ??= Date.now();
        return Promise.resolve(jobs.map((job) => ({ id: job.id, failed: false })));
      });
      await queue.enqueueRunCell(jobFor(workbook), startAfter);
      const deadline = Date.now() + 20_000;
      while (handledAt === null && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      await queue.stop();
    }
    expect(handledAt).not.toBeNull();
    // Same machine, but pg-boss compares with the database clock: allow a little skew.
    expect(handledAt ?? 0).toBeGreaterThanOrEqual(startAfter.getTime() - 250);
  });

  it('schedules the daily backup only while BACKUP_DIR is set', async () => {
    const queue = await createPgBossQueue(url, (error) => {
      throw error;
    });
    const scheduled = () =>
      db.query(sql`SELECT cron FROM pgboss.schedule WHERE name = 'backup-database'`);
    try {
      await queue.workDailyBackup(() => Promise.resolve());
      expect(await scheduled()).toEqual([{ cron: '30 2 * * *' }]);
      await queue.workDailyBackup(undefined);
      expect(await scheduled()).toEqual([]);
    } finally {
      await queue.stop();
    }
  });

  it('reports the depth of every worker queue from pg-boss', async () => {
    const queue = await createPgBossQueue(url, (error) => {
      throw error;
    });
    try {
      const stats = await queue.stats();
      expect(stats.map((s) => s.queue).sort()).toEqual([
        'backup-database',
        'cleanup-logs',
        'run-cell',
        'send-emails',
      ]);
      for (const s of stats) {
        for (const count of [s.queued, s.active, s.failed]) {
          expect(Number.isInteger(count) && count >= 0).toBe(true);
        }
      }
    } finally {
      await queue.stop();
    }
  });

  it(`marks the source unavailable after ${String(failuresBeforeUnavailable)} failed runs`, async () => {
    const workbook = await create();
    const first = new Date('2026-12-25T10:00:00.000Z').getTime();
    for (let i = 0; i < failuresBeforeUnavailable; i += 1) {
      const outcome = await handleRunCellJob(
        jobFor(workbook),
        depsWith(ratePool(null), first + i * 60_000),
      );
      expect(outcome).toMatchObject({ status: 'saved', errors: ['CONNECTION_FAILED'] });
    }
    const values = await createWorkbookRepository(db).loadWorkbookValues(admin, workbook.id, 0);
    expect(values?.cells.find((cell) => cell.cellId === 'rate-1')).toEqual({
      cellId: 'rate-1',
      value: valueOf(workbook, 'rate-1'),
      errors: ['CONNECTION_FAILED'],
      unavailableSince: new Date(first).toISOString(),
    });

    await handleRunCellJob(jobFor(workbook), depsWith(ratePool(4), first + 10 * 60_000));
    const recovered = await createWorkbookRepository(db).loadWorkbookValues(admin, workbook.id, 0);
    expect(recovered?.cells.find((cell) => cell.cellId === 'rate-1')).toEqual({
      cellId: 'rate-1',
      value: { type: 'json', value: 4 },
      errors: [],
      unavailableSince: null,
    });
  });
});
