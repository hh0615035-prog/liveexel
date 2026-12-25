import { describe, expect, it } from 'vitest';
import { handleRunCellBatch, type BatchDeps } from './batch.js';
import type { FetchOutcome, RequestPool } from './request-pool.js';
import { createFakeStore } from './testing/fake-store.js';
import { testWorkbook } from './testing/workbook.js';

const jobData = (cellId: string) => ({
  workspaceId: 'ws-worker',
  workbookId: 'wb-worker',
  tableId: 'rates',
  cellId,
  revision: 0,
});

const quietLogger = () => {
  const lines: string[] = [];
  const log = (_object: unknown, message?: string) => {
    lines.push(message ?? '');
  };
  return { lines, logger: { info: log, warn: log, error: log } as BatchDeps['logger'] };
};

describe('a batch of run-cell jobs', () => {
  it('shares one request pool: identical requests of different cells are made once', async () => {
    const store = createFakeStore(testWorkbook());
    let calls = 0;
    let pools = 0;
    const createPool = (): RequestPool => {
      pools += 1;
      const seen = new Map<string, Promise<FetchOutcome>>();
      return {
        fetch: (_actor, request) => {
          const known = seen.get(request.url);
          if (known !== undefined) return known;
          calls += 1;
          const answer = Promise.resolve<FetchOutcome>({
            ok: true,
            value: { type: 'json', value: 3 },
          });
          seen.set(request.url, answer);
          return answer;
        },
      };
    };
    const { logger } = quietLogger();
    const handled = await handleRunCellBatch(
      [
        { id: 'job-1', data: jobData('rate-1') },
        { id: 'job-2', data: jobData('rate-2') },
      ],
      {
        store,
        createPool,
        now: () => 0,
        generateId: () => crypto.randomUUID(),
        enqueue: () => Promise.resolve(),
        logger,
      },
    );
    expect(handled).toEqual([
      { id: 'job-1', failed: false },
      { id: 'job-2', failed: false },
    ]);
    expect(pools).toBe(1);
    expect(calls).toBe(1);
    expect(store.saves).toHaveLength(2);
  });

  it('completes jobs it cannot read, and fails a job that throws so it is retried', async () => {
    const store = createFakeStore(testWorkbook());
    store.loadWorkbookState = () => Promise.reject(new Error('database down'));
    const { lines, logger } = quietLogger();
    const handled = await handleRunCellBatch(
      [
        { id: 'bad', data: { cellId: 'rate-1' } },
        { id: 'job-1', data: jobData('rate-1') },
      ],
      {
        store,
        createPool: () => ({ fetch: () => Promise.reject(new Error('unused')) }),
        now: () => 0,
        generateId: () => crypto.randomUUID(),
        enqueue: () => Promise.resolve(),
        logger,
      },
    );
    expect(handled).toEqual([
      { id: 'bad', failed: false },
      { id: 'job-1', failed: true },
    ]);
    expect(lines).toEqual(['invalid run-cell job dropped', 'cell run failed']);
  });
});
