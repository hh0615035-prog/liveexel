import { CellId, TableId, WorkbookId, WorkspaceId } from '@livetables/contracts';
import type { RunnableCell, RunnableCursor } from '@livetables/server-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunCellJob } from './jobs.js';
import { POLL_PAGE_SIZE, pollOnce, startPoller, type PollerDeps } from './poller.js';

const NOW = new Date('2026-12-25T10:00:00Z').getTime();

const runnable = (index: number, due: boolean): RunnableCell => ({
  workspaceId: WorkspaceId.parse('ws'),
  workbookId: WorkbookId.parse('wb'),
  tableId: TableId.parse('t'),
  cellId: CellId.parse(`c${String(index).padStart(5, '0')}`),
  settings: null,
  lastRunAt: null,
  runRequestedAt: due ? new Date(NOW) : null,
  revision: 2,
});

const quiet = { info: () => undefined, error: () => undefined };

/** Serves `cells` in pages, as the repository does (after the cursor, in order). */
const lister = (cells: readonly RunnableCell[]) => {
  const pages: (RunnableCursor | null)[] = [];
  const list: PollerDeps['listRunnableCells'] = (limit, cursor) => {
    pages.push(cursor);
    const start = cursor === null ? 0 : cells.findIndex((c) => c.cellId === cursor.cellId) + 1;
    return Promise.resolve(cells.slice(start, start + limit));
  };
  return { list, pages };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('the poller', () => {
  it('queues a job for each due cell, page by page', async () => {
    const cells = Array.from({ length: POLL_PAGE_SIZE + 3 }, (_, i) => runnable(i, i % 2 === 0));
    const { list, pages } = lister(cells);
    const queued: RunCellJob[] = [];
    const count = await pollOnce({
      listRunnableCells: list,
      enqueue: (job) => {
        queued.push(job);
        return Promise.resolve();
      },
      now: () => NOW,
      logger: quiet,
    });
    expect(pages).toHaveLength(2);
    expect(count).toBe(Math.ceil((POLL_PAGE_SIZE + 3) / 2));
    expect(queued[0]).toEqual({
      workspaceId: 'ws',
      workbookId: 'wb',
      tableId: 't',
      cellId: 'c00000',
      revision: 2,
    });
  });

  it('polls every interval, logs a failed poll and goes on, and stops cleanly', async () => {
    vi.useFakeTimers();
    let polls = 0;
    const errors: string[] = [];
    const poller = startPoller(
      {
        listRunnableCells: () => {
          polls += 1;
          return polls === 2 ? Promise.reject(new Error('db down')) : Promise.resolve([]);
        },
        enqueue: () => Promise.resolve(),
        now: () => NOW,
        logger: { info: () => undefined, error: (_o: unknown, m?: string) => errors.push(m ?? '') },
      },
      1000,
    );
    await vi.advanceTimersByTimeAsync(2500);
    expect(polls).toBe(3);
    expect(errors).toEqual(['poll failed']);
    await poller.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(polls).toBe(3);
  });
});
