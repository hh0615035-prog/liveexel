import {
  CellId,
  TableId,
  WorkbookId,
  WorkspaceId,
  maxValueWriteAttempts,
  type Workbook,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { handleRunCellJob, runCellJobKey, type RunCellJob, type RunCellJobDeps } from './jobs.js';
import type { RunNotifications } from './notify.js';
import type { RequestPool } from './request-pool.js';
import { createFakeStore, type FakeStore } from './testing/fake-store.js';
import { RATE_URL, alertSchema, testWorkbook, valueOf } from './testing/workbook.js';

const NOW = new Date('2026-12-25T10:00:00Z').getTime();

const job = (revision = 0): RunCellJob => ({
  workspaceId: WorkspaceId.parse('ws-worker'),
  workbookId: WorkbookId.parse('wb-worker'),
  tableId: TableId.parse('rates'),
  cellId: CellId.parse('rate-1'),
  revision,
});

const answering = (rate: number): RequestPool & { urls: string[] } => {
  const urls: string[] = [];
  return {
    urls,
    fetch: (_actor, request) => {
      urls.push(request.url);
      return Promise.resolve(
        request.url === RATE_URL
          ? { ok: true, value: { type: 'json', value: rate } }
          : { ok: false, code: 'CONNECTION_FAILED' },
      );
    },
  };
};

const setup = (store: FakeStore = createFakeStore(testWorkbook()), pool = answering(2)) => {
  const queued: RunCellJob[] = [];
  let ids = 0;
  const deps: RunCellJobDeps = {
    store,
    pool,
    now: () => NOW,
    generateId: () => `op-${String((ids += 1))}`,
    enqueue: (next) => {
      queued.push(next);
      return Promise.resolve();
    },
  };
  return { store, pool, queued, deps };
};

/** The test workbook where copy-1 (a dependent of rate-1) asks for a notification. */
const alerting = (revision = 0): Workbook => {
  const workbook = testWorkbook(revision);
  return {
    ...workbook,
    tables: workbook.tables.map((table) => ({
      ...table,
      cells: table.cells.map((cell) =>
        cell.id === 'copy-1' ? { ...cell, schema: alertSchema('rate-1', 'Rate {value}') } : cell,
      ),
    })),
  };
};

describe('the run-cell job', () => {
  it('keys jobs by workbook, cell and revision', () => {
    expect(runCellJobKey(job(3))).toBe('wb-worker/rate-1@3');
  });

  it('writes the values without changing the revision, guarded by the values version', async () => {
    const { store, deps } = setup();
    expect(await handleRunCellJob(job(), deps)).toEqual({
      status: 'saved',
      valuesVersion: 2,
      errors: [],
    });
    expect(store.saves).toHaveLength(1);
    const [save] = store.saves;
    expect(save?.options?.valuesVersion).toBe(1);
    expect(save?.next.revision).toBe(0);
    expect(valueOf(save?.next ?? testWorkbook(), 'copy-1')).toEqual({ type: 'json', value: 2 });
  });

  it('is idempotent: a retry writes the same values again', async () => {
    const { store, deps } = setup();
    await handleRunCellJob(job(), deps);
    const first = store.workbook;
    await handleRunCellJob(job(), deps);
    expect(store.workbook).toEqual(first);
  });

  it('records the notifications of a saved run, after the save', async () => {
    const { store, deps } = setup(createFakeStore(alerting()));
    const notified: { run: RunNotifications; saves: number }[] = [];
    const notify = (run: RunNotifications) => {
      notified.push({ run, saves: store.saves.length });
      return Promise.resolve();
    };
    expect((await handleRunCellJob(job(), { ...deps, notify })).status).toBe('saved');
    expect(notified).toEqual([
      {
        run: {
          workspaceId: 'ws-worker',
          workbookId: 'wb-worker',
          at: new Date(NOW),
          requests: [
            { cellId: 'copy-1', channel: 'email', message: 'Rate 2', recipients: ['user-1'] },
          ],
        },
        saves: 1,
      },
    ]);
  });

  it('records no notification for a run whose result was dropped', async () => {
    const { store, deps } = setup(createFakeStore(alerting()));
    store.beforeSave = () => {
      store.workbook = alerting(1);
    };
    const notified: RunNotifications[] = [];
    const notify = (run: RunNotifications) => {
      notified.push(run);
      return Promise.resolve();
    };
    expect((await handleRunCellJob(job(), { ...deps, notify })).status).toBe('requeued');
    expect(notified).toEqual([]);
  });

  it('queues a job for the new revision instead of running an old one', async () => {
    const { deps, queued, pool, store } = setup(createFakeStore(testWorkbook(5)));
    expect(await handleRunCellJob(job(4), deps)).toEqual({ status: 'requeued', revision: 5 });
    expect(queued).toEqual([job(5)]);
    expect(pool.urls).toEqual([]);
    expect(store.saves).toEqual([]);
  });

  it('drops the result when the revision changes during the run, and queues a new job', async () => {
    const { deps, queued, store } = setup();
    store.beforeSave = () => {
      store.workbook = testWorkbook(1);
    };
    expect(await handleRunCellJob(job(), deps)).toEqual({ status: 'requeued', revision: 1 });
    expect(queued).toEqual([job(1)]);
    expect(store.saves).toEqual([]);
  });

  it('runs again on values written meanwhile, and gives up after maxValueWriteAttempts', async () => {
    const { deps, store } = setup();
    let races = 1;
    store.beforeSave = () => {
      if (races > 0) store.valuesVersion += 1;
      races -= 1;
    };
    expect(await handleRunCellJob(job(), deps)).toMatchObject({ status: 'saved' });

    const busy = setup();
    busy.store.beforeSave = () => {
      busy.store.valuesVersion += 1;
    };
    expect(await handleRunCellJob(job(), busy.deps)).toEqual({ status: 'busy' });
    expect(busy.pool.urls).toHaveLength(maxValueWriteAttempts);
  });

  it('records a failed source as errors and keeps the values', async () => {
    const failing: RequestPool = {
      fetch: () => Promise.resolve({ ok: false, code: 'TIMEOUT' }),
    };
    const { deps, store } = setup(createFakeStore(testWorkbook()), { ...failing, urls: [] });
    expect(await handleRunCellJob(job(), deps)).toMatchObject({
      status: 'saved',
      errors: ['TIMEOUT'],
    });
    const [save] = store.saves;
    expect(save?.next).toBe(save?.previous);
    expect(save?.options?.cells).toEqual([
      {
        tableId: 'rates',
        cellId: 'rate-1',
        errors: ['TIMEOUT'],
        run: { at: new Date(NOW), sourceFailed: true },
      },
    ]);
  });

  it('skips a deleted workbook, a removed or paused cell and a workspace without an admin', async () => {
    const gone = setup();
    gone.store.workbook = null;
    expect(await handleRunCellJob(job(), gone.deps)).toEqual({
      status: 'skipped',
      reason: 'workbook',
    });
    const cell = setup();
    expect(
      await handleRunCellJob({ ...job(), cellId: CellId.parse('removed') }, cell.deps),
    ).toEqual({ status: 'skipped', reason: 'cell' });
    // A cell paused after its job was queued: nothing is fetched or written.
    const wb = testWorkbook();
    const paused = setup(
      createFakeStore({
        ...wb,
        tables: wb.tables.map((table) => ({
          ...table,
          cells: table.cells.map((c) =>
            c.id === 'rate-1' && c.settings !== undefined
              ? { ...c, settings: { ...c.settings, paused: true } }
              : c,
          ),
        })),
      }),
    );
    expect(await handleRunCellJob(job(), paused.deps)).toEqual({
      status: 'skipped',
      reason: 'paused',
    });
    expect(paused.pool.urls).toEqual([]);
    expect(paused.store.saves).toEqual([]);
    const orphan = setup();
    orphan.store.admin = false;
    expect(await handleRunCellJob(job(), orphan.deps)).toEqual({
      status: 'skipped',
      reason: 'actor',
    });
  });
});
