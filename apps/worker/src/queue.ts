// The job queue, kept in PostgreSQL by pg-boss (its own schema, `pgboss`, which it creates and
// migrates itself). The rest of the worker sees only this small interface, so it can be tested
// without a database.
import {
  backupJobTimeoutMinutes,
  workerBatchSize,
  workerJobRetries,
  workerShutdownMillis,
} from '@livetables/contracts';
import { PgBoss, type Job } from 'pg-boss';
import { RUN_CELL_QUEUE, runCellJobKey, type RunCellJob } from './jobs.js';
import type { QueueStats } from './observability.js';

export const CLEANUP_QUEUE = 'cleanup-logs';
/** Every day at 03:00 UTC. */
export const CLEANUP_CRON = '0 3 * * *';
export const BACKUP_QUEUE = 'backup-database';
/** Every day at 02:30 UTC, before the clean-up (P49). */
export const BACKUP_CRON = '30 2 * * *';
export const EMAIL_QUEUE = 'send-emails';
/** Every minute: pending notification emails, and the bounce poll when due (P38). */
export const EMAIL_CRON = '* * * * *';

/** One handled job: its id, and whether it must be retried. */
export interface HandledJob {
  readonly id: string;
  readonly failed: boolean;
}

export interface JobQueue {
  /**
   * Queues a run of one cell, unless the same job key is already queued; with `startAfter` the
   * job waits in the queue until then.
   */
  enqueueRunCell(job: RunCellJob, startAfter?: Date): Promise<void>;
  /** Handles run-cell jobs in batches of workerBatchSize; a failed job is retried. */
  workRunCell(handler: (jobs: readonly Job<unknown>[]) => Promise<HandledJob[]>): Promise<void>;
  /** Runs `handler` once a day (CLEANUP_CRON). */
  workDailyCleanup(handler: () => Promise<void>): Promise<void>;
  /**
   * Runs `handler` once a day (BACKUP_CRON). Without a handler (BACKUP_DIR not set), removes the
   * schedule an earlier start may have left, so no backup jobs pile up unhandled.
   */
  workDailyBackup(handler: (() => Promise<void>) | undefined): Promise<void>;
  /** Runs `handler` every minute (EMAIL_CRON). */
  workEmails(handler: () => Promise<void>): Promise<void>;
  /** Jobs in each queue of the worker, as pg-boss last counted them (the queue depth). */
  stats(): Promise<readonly QueueStats[]>;
  /** Stops taking jobs and waits up to workerShutdownMillis for those in progress. */
  stop(): Promise<void>;
}

export const createPgBossQueue = async (
  connectionString: string,
  onError: (error: Error) => void,
): Promise<JobQueue> => {
  const boss = new PgBoss(connectionString);
  boss.on('error', onError);
  await boss.start();
  // stately: at most one queued and one running job per key (cell and revision).
  await boss.createQueue(RUN_CELL_QUEUE, {
    policy: 'stately',
    retryLimit: workerJobRetries,
    retryBackoff: true,
  });
  await boss.createQueue(CLEANUP_QUEUE, { retryLimit: workerJobRetries, retryBackoff: true });
  // Exclusive: one backup at a time; a long one may run up to backupJobTimeoutMinutes.
  await boss.createQueue(BACKUP_QUEUE, {
    policy: 'exclusive',
    retryLimit: workerJobRetries,
    retryBackoff: true,
    expireInSeconds: backupJobTimeoutMinutes * 60,
  });
  // No retries: the next minute's job does the same work.
  await boss.createQueue(EMAIL_QUEUE, { policy: 'exclusive', retryLimit: 0 });

  return {
    enqueueRunCell: async (job, startAfter) => {
      await boss.send(RUN_CELL_QUEUE, job, {
        singletonKey: runCellJobKey(job),
        ...(startAfter === undefined ? {} : { startAfter }),
      });
    },
    workRunCell: async (handler) => {
      await boss.work<unknown>(
        RUN_CELL_QUEUE,
        // Jobs are fetched as soon as they are queued; workerPollSeconds paces the poller.
        { batchSize: workerBatchSize, perJobResults: true },
        async (jobs) => {
          const handled = await handler(jobs);
          return handled.map((job) => ({
            id: job.id,
            status: job.failed ? 'failed' : 'completed',
          }));
        },
      );
    },
    workDailyCleanup: async (handler) => {
      await boss.schedule(CLEANUP_QUEUE, CLEANUP_CRON, null, { tz: 'UTC' });
      await boss.work(CLEANUP_QUEUE, async () => {
        await handler();
      });
    },
    workDailyBackup: async (handler) => {
      if (handler === undefined) {
        await boss.unschedule(BACKUP_QUEUE);
        return;
      }
      await boss.schedule(BACKUP_QUEUE, BACKUP_CRON, null, { tz: 'UTC' });
      await boss.work(BACKUP_QUEUE, async () => {
        await handler();
      });
    },
    workEmails: async (handler) => {
      await boss.schedule(EMAIL_QUEUE, EMAIL_CRON, null, { tz: 'UTC' });
      await boss.work(EMAIL_QUEUE, async () => {
        await handler();
      });
    },
    stats: async () =>
      (await boss.getQueues([RUN_CELL_QUEUE, CLEANUP_QUEUE, BACKUP_QUEUE, EMAIL_QUEUE])).map(
        (queue) => ({
          queue: queue.name,
          queued: queue.queuedCount,
          active: queue.activeCount,
          failed: queue.failedCount,
        }),
      ),
    stop: () => boss.stop({ graceful: true, timeout: workerShutdownMillis, close: true }),
  };
};
