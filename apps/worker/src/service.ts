// Wires the worker together: the database, the proxy (the one place secrets are used: it injects
// them into request headers), the pg-boss queue, the poller, the daily clean-up, with BACKUP_DIR
// the daily database backup (P49) and, with an
// email provider, the notification emails (sent after a run queues some, and every minute, with
// the bounce poll every emailBouncePollMinutes) and the invitation emails (P39, every minute),
// and stops them in order on shutdown.
import { randomUUID } from 'node:crypto';
import {
  emailBouncePollMinutes,
  maxProxyRequestsPerUserPerWindow,
  maxProxyRequestsPerWorkspacePerWindow,
} from '@livetables/contracts';
import type { ServerEnv } from '@livetables/contracts/server-env';
import type { Logger } from '@livetables/logger';
import {
  METRICS,
  createDatabase,
  createInvitationDeliveryRepository,
  createNotificationDeliveryRepository,
  createWorkbookRepository,
  createWorkerRepository,
  instrumentProxy,
  pruneBackups,
  writeBackupFile,
  vaultKeyringFromEnv,
  type Database,
} from '@livetables/server-core';
import { createPostgresProxy, type Proxy } from '@livetables/server-core/proxy';
import { handleRunCellBatch } from './batch.js';
import { RUN_CELL_QUEUE, type RunCellJob } from './jobs.js';
import { cleanUpLogs } from './cleanup.js';
import {
  createPostmarkProvider,
  pollEmailBounces,
  sendPendingEmails,
  type EmailProvider,
} from './email.js';
import { sendPendingInvitationEmails } from './invitation-email.js';
import { recordRunNotifications } from './notify.js';
import {
  createWorkerObservability,
  instrumentEmailProvider,
  startMetricsReporter,
  type WorkerObservability,
} from './observability.js';
import { startPoller, type Poller } from './poller.js';
import {
  BACKUP_QUEUE,
  CLEANUP_QUEUE,
  EMAIL_QUEUE,
  createPgBossQueue,
  type JobQueue,
} from './queue.js';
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
  /** PUBLIC_APP_URL: the only place an emailed message may link to, and the email's link. */
  readonly appUrl: string;
  /**
   * Sending notification and invitation emails; without it, notifications are in-app only and
   * invitations wait unsent (an admin sees "email not sent yet").
   */
  readonly email?: EmailSetup;
  /** Error tracking and metrics; to the logger by default. */
  readonly observability?: WorkerObservability;
  /** How often the metrics are logged; workerMetricsLogSeconds by default. */
  readonly metricsLogMillis?: number;
  /** BACKUP_DIR: where the daily database backup is written. Absent: no backups. */
  readonly backupDir?: string;
}

export interface EmailSetup {
  readonly provider: EmailProvider;
  /** PUBLIC_API_URL: where the unsubscribe links point. */
  readonly apiUrl: string;
}

/** Starts the job handlers and the poller on the given parts. */
export const startService = async (deps: ServiceDeps): Promise<WorkerService> => {
  const { db, queue, logger, now } = deps;
  const workbooks = createWorkbookRepository(db);
  const worker = createWorkerRepository(db);
  const enqueue = (job: RunCellJob, startAfter?: Date): Promise<void> =>
    queue.enqueueRunCell(job, startAfter);
  const delivery = createNotificationDeliveryRepository(db);
  const invitations = createInvitationDeliveryRepository(db);
  const observability = deps.observability ?? createWorkerObservability(logger);
  const { metrics, errors } = observability;
  const proxy = instrumentProxy(deps.proxy, metrics);
  const email =
    deps.email === undefined
      ? undefined
      : { ...deps.email, provider: instrumentEmailProvider(deps.email.provider, metrics) };
  const jobFailed = (queueName: string, count = 1) => {
    metrics.increment(METRICS.jobFailures, { queue: queueName }, count);
  };

  const runCellBatch = (jobs: Parameters<typeof handleRunCellBatch>[0]) =>
    handleRunCellBatch(jobs, {
      store: {
        actorForWorkspace: worker.actorForWorkspace,
        loadWorkbookState: workbooks.loadWorkbookState,
        saveWorkbookParts: workbooks.saveWorkbookParts,
      },
      createPool: () => createRequestPool(proxy),
      now,
      generateId: deps.generateId,
      enqueue,
      notify: async (run) => {
        const queued = await recordRunNotifications(run, {
          recordNotifications: delivery.recordNotifications,
          appUrl: deps.appUrl,
          emailEnabled: email !== undefined,
          logger,
        });
        if (queued > 0) void sendEmails();
      },
      logger,
    });

  // One sending round at a time; a request during a round asks for one more round after it.
  let sending: Promise<void> | null = null;
  let sendAgain = false;
  const sendEmails = (): Promise<void> => {
    if (email === undefined) return Promise.resolve();
    if (sending !== null) {
      sendAgain = true;
      return sending;
    }
    const round = async (): Promise<void> => {
      try {
        do {
          sendAgain = false;
          await sendPendingEmails({
            claimNextEmail: delivery.claimNextEmail,
            markEmailSent: delivery.markEmailSent,
            markEmailFailed: delivery.markEmailFailed,
            provider: email.provider,
            appUrl: deps.appUrl,
            apiUrl: email.apiUrl,
            now,
            logger,
          });
          await sendPendingInvitationEmails({
            claimNextInvitationEmail: invitations.claimNextInvitationEmail,
            markInvitationEmailSent: invitations.markInvitationEmailSent,
            markInvitationEmailFailed: invitations.markInvitationEmailFailed,
            provider: email.provider,
            appUrl: deps.appUrl,
            now,
            logger,
          });
        } while (sendAgain);
      } catch (error: unknown) {
        jobFailed(EMAIL_QUEUE);
        errors.capture(error, 'worker', { operation: 'send emails' });
      } finally {
        sending = null;
      }
    };
    sending = round();
    return sending;
  };

  await queue.workRunCell(async (jobs) => {
    try {
      const handled = await runCellBatch(jobs);
      const failed = handled.filter((job) => job.failed).length;
      if (failed > 0) jobFailed(RUN_CELL_QUEUE, failed);
      return handled;
    } catch (error: unknown) {
      // pg-boss retries the whole batch.
      jobFailed(RUN_CELL_QUEUE, jobs.length);
      errors.capture(error, 'worker', { operation: 'run-cell batch' });
      throw error;
    }
  });
  await queue.workDailyCleanup(async () => {
    try {
      await cleanUpLogs({ deleteExpiredLogs: worker.deleteExpiredLogs, now, logger });
    } catch (error: unknown) {
      jobFailed(CLEANUP_QUEUE);
      errors.capture(error, 'worker', { operation: 'daily clean-up' });
      throw error;
    }
  });
  const { backupDir } = deps;
  await queue.workDailyBackup(
    backupDir === undefined
      ? undefined
      : async () => {
          try {
            const backup = await writeBackupFile(db, backupDir, now);
            const deleted = await pruneBackups(backupDir, now);
            logger.info(
              { file: backup.file, totalRows: backup.totalRows, deleted },
              'database backed up',
            );
          } catch (error: unknown) {
            jobFailed(BACKUP_QUEUE);
            errors.capture(error, 'worker', { operation: 'daily backup' });
            throw error;
          }
        },
  );
  if (email !== undefined) {
    let lastBouncePoll = Number.NEGATIVE_INFINITY;
    await queue.workEmails(async () => {
      await sendEmails();
      if (now() - lastBouncePoll < emailBouncePollMinutes * 60_000) return;
      lastBouncePoll = now();
      try {
        await pollEmailBounces({
          provider: email.provider,
          recordBounces: delivery.recordBounces,
          pauseWorkspacesWithBadReputation: delivery.pauseWorkspacesWithBadReputation,
          now,
          logger,
        });
      } catch (error: unknown) {
        errors.capture(error, 'worker', { operation: 'email bounce poll' });
      }
    });
  }
  const poller: Poller = startPoller(
    { listRunnableCells: worker.listRunnableCells, enqueue, now, logger },
    deps.pollMillis,
  );
  const reporter = startMetricsReporter({
    stats: () => queue.stats(),
    observability,
    logger,
    ...(deps.metricsLogMillis === undefined ? {} : { intervalMillis: deps.metricsLogMillis }),
  });
  logger.info(
    { emailEnabled: email !== undefined, backupEnabled: backupDir !== undefined },
    'worker started',
  );

  let stopping: Promise<void> | null = null;
  return {
    stop: () => {
      stopping ??= (async () => {
        await poller.stop();
        await reporter.stop();
        await queue.stop();
        await sending;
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
  const email: EmailSetup | undefined =
    env.EMAIL_API_KEY === undefined ||
    env.EMAIL_FROM === undefined ||
    env.PUBLIC_API_URL === undefined
      ? undefined
      : {
          provider: createPostmarkProvider({ apiKey: env.EMAIL_API_KEY, from: env.EMAIL_FROM }),
          apiUrl: env.PUBLIC_API_URL,
        };
  return startService({
    db,
    proxy,
    queue,
    logger,
    now,
    generateId: randomUUID,
    appUrl: env.PUBLIC_APP_URL,
    ...(email === undefined ? {} : { email }),
    ...(env.BACKUP_DIR === undefined ? {} : { backupDir: env.BACKUP_DIR }),
  });
};
