import { createLogger } from '@livetables/logger';
import { METRICS, type Database } from '@livetables/server-core';
import type { Proxy } from '@livetables/server-core/proxy';
import { describe, expect, it } from 'vitest';
import { cleanUpLogs } from './cleanup.js';
import type { JobQueue } from './queue.js';
import { createWorkerObservability, type WorkerObservability } from './observability.js';
import { createWindowLimiter } from './rate-limit.js';
import { startService, type ServiceDeps } from './service.js';

const silent = () => createLogger({ name: 'worker-test', level: 'silent' });

/** Starts the service on fakes; `events` records what was started and stopped, in order. */
const started = async (
  email?: ServiceDeps['email'],
  options: { failQueries?: boolean; observability?: WorkerObservability } = {},
) => {
  const events: string[] = [];
  const handlers: { cleanup?: () => Promise<void> } = {};
  const db: Database = {
    query: () =>
      options.failQueries === true
        ? Promise.reject(new Error('database unavailable'))
        : Promise.resolve([]),
    transaction: (work) => work({ query: () => Promise.resolve([]) }),
    close: () => {
      events.push('db closed');
      return Promise.resolve();
    },
  };
  const queue: JobQueue = {
    enqueueRunCell: () => Promise.resolve(),
    workRunCell: () => {
      events.push('run-cell worker');
      return Promise.resolve();
    },
    workDailyCleanup: (handler) => {
      events.push('cleanup worker');
      handlers.cleanup = handler;
      return Promise.resolve();
    },
    workEmails: () => {
      events.push('email worker');
      return Promise.resolve();
    },
    stats: () => Promise.resolve([{ queue: 'run-cell', queued: 3, active: 1, failed: 0 }]),
    stop: () => {
      events.push('queue stopped');
      return Promise.resolve();
    },
  };
  const proxy: Proxy = { get: () => Promise.resolve({ ok: false, error: 'TIMEOUT' }) };
  const service = await startService({
    db,
    proxy,
    queue,
    logger: silent(),
    now: () => 0,
    generateId: () => 'id',
    pollMillis: 60_000,
    appUrl: 'https://app.example.com',
    ...(email === undefined ? {} : { email }),
    ...(options.observability === undefined ? {} : { observability: options.observability }),
  });
  return { service, events, handlers };
};

describe('the worker service', () => {
  it('starts the job handlers and the poller, and shuts down in order, once', async () => {
    const { service, events } = await started();
    await Promise.all([service.stop(), service.stop()]);
    expect(events).toEqual(['run-cell worker', 'cleanup worker', 'queue stopped', 'db closed']);
  });

  it('sends emails every minute only with an email provider', async () => {
    const { service, events } = await started({
      provider: {
        send: () => Promise.resolve({ ok: true, providerMessageId: 'x' }),
        bounces: () => Promise.resolve([]),
      },
      apiUrl: 'https://api.example.com',
    });
    await service.stop();
    expect(events).toEqual([
      'run-cell worker',
      'cleanup worker',
      'email worker',
      'queue stopped',
      'db closed',
    ]);
  });
});

describe('job failures', () => {
  it('counts a failed clean-up job, reports it scrubbed, and lets pg-boss retry it', async () => {
    const lines: string[] = [];
    const logger = createLogger({
      name: 'worker-test',
      destination: { write: (line: string) => lines.push(line) },
    });
    const observability = createWorkerObservability(logger);
    const { service, handlers } = await started(undefined, { failQueries: true, observability });
    await expect(handlers.cleanup?.()).rejects.toThrow('database unavailable');
    await service.stop();
    expect(observability.metrics.value(METRICS.jobFailures, { queue: 'cleanup-logs' })).toBe(1);
    const captured = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line['event'] === 'error.captured');
    expect(captured).toEqual([
      expect.objectContaining({
        source: 'worker',
        operation: 'daily clean-up',
        errorMessage: 'database unavailable',
      }),
    ]);
  });
});

describe('the daily clean-up', () => {
  it('deletes old log rows as of now and logs the counts', async () => {
    const asked: Date[] = [];
    const deleted = await cleanUpLogs({
      deleteExpiredLogs: (now) => {
        asked.push(now);
        return Promise.resolve({
          requestLog: 4,
          securityLog: 1,
          webhookEvents: 2,
          notifications: 5,
          emailBounces: 1,
          cellHistoryExpired: 3,
          cellHistoryDownsampled: 6,
        });
      },
      now: () => Date.UTC(2026, 11, 25, 3),
      logger: silent(),
    });
    expect(deleted).toEqual({
      requestLog: 4,
      securityLog: 1,
      webhookEvents: 2,
      notifications: 5,
      emailBounces: 1,
      cellHistoryExpired: 3,
      cellHistoryDownsampled: 6,
    });
    expect(asked).toEqual([new Date(Date.UTC(2026, 11, 25, 3))]);
  });
});

describe('the proxy rate limit of the worker', () => {
  it('allows `limit` requests per key per window', async () => {
    let now = 0;
    const limiter = createWindowLimiter(2, () => now, 1000, 10);
    const results = [];
    for (let i = 0; i < 3; i += 1) results.push((await limiter.consume('a')).allowed);
    expect(results).toEqual([true, true, false]);
    expect((await limiter.consume('b')).allowed).toBe(true);
    now = 1000;
    expect((await limiter.consume('a')).allowed).toBe(true);
  });

  it('tracks at most maxKeys keys', async () => {
    const limiter = createWindowLimiter(1, () => 0, 1000, 2);
    await limiter.consume('a');
    await limiter.consume('b');
    await limiter.consume('c');
    // "a" was dropped to make room, so it starts a new window.
    expect((await limiter.consume('a')).allowed).toBe(true);
  });
});
