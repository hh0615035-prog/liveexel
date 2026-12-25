// Wires the worker together: the database, the proxy (the one place secrets are used: it injects
// them into request headers), the pg-boss queue, the poller and the daily clean-up, and stops them
// in order on shutdown.
import { randomUUID } from 'node:crypto';
import {
  maxProxyRequestsPerUserPerWindow,
  maxProxyRequestsPerWorkspacePerWindow,
} from '@livetables/contracts';
import type { ServerEnv } from '@livetables/contracts/server-env';
import type { Logger } from '@livetables/logger';
import {
  createDatabase,
  createWorkbookRepository,
  createWorkerRepository,
  vaultKeyringFromEnv,
  type Database,
} from '@livetables/server-core';
import { createPostgresProxy, type Proxy } from '@livetables/server-core/proxy';
import { handleRunCellBatch } from './batch.js';
import type { RunCellJob } from './jobs.js';
import { cleanUpLogs } from './cleanup.js';
import { startPoller, type Poller } from './poller.js';
import { createPgBossQueue, type JobQueue } from './queue.js';
import { createWindowLimiter } from './rate-limit.js';
import { createRequestPool } from './request-pool.js';

export interface WorkerService {
  /** Graceful shutdown: no new polls or jobs, waits for running ones, closes the database. */
  stop(): Promise<void>;
}

export interface ServiceDeps {
  readonly db: Database;
  readonly proxy: Proxy;
  readonly queue: JobQueue;
  readonly logger: Logger;
  /** Epoch milliseconds. */
  readonly now: () => number;
  readonly generateId: () => string;
  /** Poll interval; workerPollSeconds by default. */
  readonly pollMillis?: number;
}

/** Starts the job handlers and the poller on the given parts. */
export const startService = async (deps: ServiceDeps): Promise<WorkerService> => {
  const { db, queue, logger, now } = deps;
  const workbooks = createWorkbookRepository(db);
  const worker = createWorkerRepository(db);
  const enqueue = (job: RunCellJob, startAfter?: Date): Promise<void> =>
    queue.enqueueRunCell(job, startAfter);

  await queue.workRunCell((jobs) =>
    handleRunCellBatch(jobs, {
      store: {
        actorForWorkspace: worker.actorForWorkspace,
        loadWorkbookState: workbooks.loadWorkbookState,
        saveWorkbookParts: workbooks.saveWorkbookParts,
      },
      createPool: () => createRequestPool(deps.proxy),
      now,
      generateId: deps.generateId,
      enqueue,
      logger,
    }),
  );
  await queue.workDailyCleanup(async () => {
    await cleanUpLogs({ deleteExpiredLogs: worker.deleteExpiredLogs, now, logger });
  });
  const poller: Poller = startPoller(
    { listRunnableCells: worker.listRunnableCells, enqueue, now, logger },
    deps.pollMillis,
  );
  logger.info('worker started');

  let stopping: Promise<void> | null = null;
  return {
    stop: () => {
      stopping ??= (async () => {
        await poller.stop();
        await queue.stop();
        await db.close();
        logger.info('worker stopped');
      })();
      return stopping;
    },
  };
};

/** The worker of this process, from the validated environment. */
export const startWorker = async (env: ServerEnv, logger: Logger): Promise<WorkerService> => {
  const now = (): number => Date.now();
  const db = createDatabase({
    url: env.DATABASE_URL,
    onIdleError: (error) => {
      logger.error({ err: error }, 'database connection failed');
    },
  });
  const proxy = createPostgresProxy(db, vaultKeyringFromEnv(process.env), {
    limiters: {
      user: createWindowLimiter(maxProxyRequestsPerUserPerWindow, now),
      workspace: createWindowLimiter(maxProxyRequestsPerWorkspacePerWindow, now),
    },
  });
  const queue = await createPgBossQueue(env.DATABASE_URL, (error) => {
    logger.error({ err: error }, 'queue error');
  });
  return startService({ db, proxy, queue, logger, now, generateId: randomUUID });
};
