// Every workerPollSeconds the poller lists the live cells that may run (a schedule, a requested
// run or a failing source), and queues a run-cell job for each one whose next run (nextRunAt)
// starts before the next poll: at once when it is due, else to start at that moment, so interval
// boundaries, daily times and settle times are kept more precisely than the poll interval. The
// queue deduplicates by job key, so a cell still queued from an earlier poll is not queued twice.
import { workerPollSeconds } from '@livetables/contracts';
import type { Logger } from '@livetables/logger';
import type { RunnableCell, RunnableCursor } from '@livetables/server-core';
import type { RunCellJob } from './jobs.js';
import { nextRunAt } from './schedule.js';

/** How many cells one listing query returns. */
export const POLL_PAGE_SIZE = 500;

export interface PollerDeps {
  readonly listRunnableCells: (
    limit: number,
    cursor: RunnableCursor | null,
  ) => Promise<RunnableCell[]>;
  /** Queues a job; with `startAfter` it starts then. */
  readonly enqueue: (job: RunCellJob, startAfter?: Date) => Promise<void>;
  /** Epoch milliseconds. */
  readonly now: () => number;
  /** How far ahead a run is queued, in milliseconds: the poll interval (workerPollSeconds). */
  readonly lookaheadMillis?: number;
  readonly logger: Pick<Logger, 'info' | 'error'>;
}

/** Queues a job for every cell due before the next poll; returns how many were queued. */
export const pollOnce = async (deps: PollerDeps): Promise<number> => {
  const now = deps.now();
  const horizon = now + (deps.lookaheadMillis ?? workerPollSeconds * 1000);
  let cursor: RunnableCursor | null = null;
  let queued = 0;
  for (;;) {
    const page = await deps.listRunnableCells(POLL_PAGE_SIZE, cursor);
    for (const cell of page) {
      const start = nextRunAt(cell, now);
      if (start === null || start >= horizon) continue;
      const job: RunCellJob = {
        workspaceId: cell.workspaceId,
        workbookId: cell.workbookId,
        tableId: cell.tableId,
        cellId: cell.cellId,
        revision: cell.revision,
      };
      await (start > now ? deps.enqueue(job, new Date(start)) : deps.enqueue(job));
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
  const polled: PollerDeps = { lookaheadMillis: intervalMillis, ...deps };
  let running: Promise<void> = Promise.resolve();
  let busy = false;
  let stopped = false;
  const tick = (): void => {
    if (stopped || busy) return;
    busy = true;
    running = pollOnce(polled)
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
