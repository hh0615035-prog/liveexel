import { createLogger } from '@livetables/logger';
import { METRICS } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import type { EmailProvider, OutgoingEmail, SendResult } from './email.js';
import {
  createWorkerObservability,
  instrumentEmailProvider,
  recordQueueDepth,
  startMetricsReporter,
  workerMetricsSnapshot,
} from './observability.js';

const capture = () => {
  const lines: string[] = [];
  const logger = createLogger({
    name: 'worker-test',
    destination: { write: (line: string) => lines.push(line) },
  });
  return { lines, logger };
};

const parsed = (lines: readonly string[]) =>
  lines.map((line) => JSON.parse(line) as Record<string, unknown>);

const email: OutgoingEmail = { to: 'jane@example.com', subject: 'Hi', text: 'Hello' };

describe('worker metrics', () => {
  it('records the queue depth by queue and state', () => {
    const { metrics } = createWorkerObservability(capture().logger);
    recordQueueDepth(metrics, [
      { queue: 'run-cell', queued: 4, active: 2, failed: 1 },
      { queue: 'send-emails', queued: 0, active: 0, failed: 0 },
    ]);
    expect(metrics.value(METRICS.queueDepth, { queue: 'run-cell', state: 'queued' })).toBe(4);
    expect(metrics.render()).toContain('worker_queue_depth{queue="run-cell",state="active"} 2');
    expect(workerMetricsSnapshot(metrics).queueDepth).toEqual({
      'run-cell': { queued: 4, active: 2, failed: 1 },
      'send-emails': { queued: 0, active: 0, failed: 0 },
    });
  });

  it('summarizes job failures and the upstream error rate', () => {
    const { metrics } = createWorkerObservability(capture().logger);
    metrics.increment(METRICS.jobFailures, { queue: 'run-cell' }, 2);
    metrics.increment(METRICS.upstreamRequests, { upstream: 'http', outcome: 'ok' }, 3);
    metrics.increment(METRICS.upstreamRequests, { upstream: 'http', outcome: 'error' });
    expect(workerMetricsSnapshot(metrics)).toEqual({
      queueDepth: {},
      jobFailures: { 'run-cell': 2 },
      upstream: {
        http: { ok: 3, error: 1, errorRate: 0.25 },
        email: { ok: 0, error: 0, errorRate: 0 },
      },
    });
  });

  it('logs one "worker.metrics" line per report and stops cleanly', async () => {
    const { lines, logger } = capture();
    const observability = createWorkerObservability(logger);
    const reporter = startMetricsReporter({
      stats: () => Promise.resolve([{ queue: 'run-cell', queued: 7, active: 0, failed: 0 }]),
      observability,
      logger,
      intervalMillis: 60_000,
    });
    await reporter.report();
    await reporter.stop();
    expect(parsed(lines)).toEqual([
      expect.objectContaining({
        event: 'worker.metrics',
        msg: 'worker metrics',
        queueDepth: { 'run-cell': { queued: 7, active: 0, failed: 0 } },
      }),
    ]);
  });

  it('reports a queue it cannot read, and still logs the other metrics', async () => {
    const { lines, logger } = capture();
    const observability = createWorkerObservability(logger);
    const reporter = startMetricsReporter({
      stats: () => Promise.reject(new Error('pg-boss unavailable')),
      observability,
      logger,
    });
    await reporter.report();
    await reporter.stop();
    expect(parsed(lines).map((line) => line['event'])).toEqual([
      'error.captured',
      'worker.metrics',
    ]);
    expect(observability.metrics.value(METRICS.errorsCaptured, { source: 'worker' })).toBe(1);
  });
});

describe('instrumentEmailProvider', () => {
  const provider = (results: SendResult[], bounces: unknown): EmailProvider => ({
    send: () => {
      const next = results.shift();
      return next === undefined
        ? Promise.reject(new Error('socket hang up'))
        : Promise.resolve(next);
    },
    bounces: () => (bounces === null ? Promise.resolve(null) : Promise.resolve([])),
  });

  it('counts answers as ok, and transient failures, thrown errors and unread bounces as errors', async () => {
    const { metrics } = createWorkerObservability(capture().logger);
    const counted = instrumentEmailProvider(
      provider(
        [
          { ok: true, providerMessageId: 'm1' },
          // The address was refused: the provider worked.
          { ok: false, code: '406', retry: false },
          { ok: false, code: '500', retry: true },
        ],
        null,
      ),
      metrics,
    );
    await counted.send(email);
    await counted.send(email);
    await counted.send(email);
    await expect(counted.send(email)).rejects.toThrow('socket hang up');
    expect(await counted.bounces(new Date(0))).toBeNull();
    const count = (outcome: string) =>
      metrics.value(METRICS.upstreamRequests, { upstream: 'email', outcome });
    expect(count('ok')).toBe(2);
    expect(count('error')).toBe(3);
  });
});
