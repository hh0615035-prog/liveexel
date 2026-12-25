// Every workerPollSeconds the poller lists the live cells that may run (a schedule or a requested
// run), and queues a run-cell job for each one that is due. The queue deduplicates by job key, so
// a cell still queued from an earlier poll is not queued twice.
import { workerPollSeconds } from '@livetables/contracts';
import type { Logger } from '@livetables/logger';
import type { RunnableCell, RunnableCursor } from '@livetables/server-core';
import type { RunCellJob } from './jobs.js';
import { isDue } from './schedule.js';

/** How many cells one listing query returns. */
export const POLL_PAGE_SIZE = 500;

export interface PollerDeps {
  readonly listRunnableCells: (
    limit: number,
    cursor: RunnableCursor | null,
  ) => Promise<RunnableCell[]>;
  readonly enqueue: (job: RunCellJob) => Promise<void>;
  /** Epoch milliseconds. */
  readonly now: () => number;
  readonly logger: Pick<Logger, 'info' | 'error'>;
}

/** Queues a job for every due cell; returns how many were queued. */
export const pollOnce = async (deps: PollerDeps): Promise<number> => {
  const now = deps.now();
  let cursor: RunnableCursor | null = null;
  let queued = 0;
  for (;;) {
    const page = await deps.listRunnableCells(POLL_PAGE_SIZE, cursor);
    for (const cell of page) {
      if (!isDue(cell, now)) continue;
      await deps.enqueue({
        workspaceId: cell.workspaceId,
        workbookId: cell.workbookId,
        tableId: cell.tableId,
        cellId: cell.cellId,
        revision: cell.revision,
      });
      queued += 1;
    }
    const last = page.at(-1);
    if (last === undefined || page.length < POLL_PAGE_SIZE) return queued;
    cursor = last;
  }
};

export interface Poller {
  /** Stops polling and waits for a poll in progress. */
  stop(): Promise<void>;
}

/**
 * Polls now and then every `intervalMillis` (workerPollSeconds by default). A failed poll is
 * logged and the next one runs as planned; polls never overlap.
 */
export const startPoller = (
  deps: PollerDeps,
  intervalMillis: number = workerPollSeconds * 1000,
): Poller => {
  let running: Promise<void> = Promise.resolve();
  let busy = false;
  let stopped = false;
  const tick = (): void => {
    if (stopped || busy) return;
    busy = true;
    running = pollOnce(deps)
      .then(
        (queued) => {
          if (queued > 0) deps.logger.info({ queued }, 'cells queued');
        },
        (error: unknown) => {
          deps.logger.error({ err: error }, 'poll failed');
        },
      )
      .finally(() => {
        busy = false;
      });
  };
  tick();
  const timer = setInterval(tick, intervalMillis);
  return {
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
};
