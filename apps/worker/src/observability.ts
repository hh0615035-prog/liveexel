// Observability of the worker (P48): error tracking (scrubbed, to the log), and metrics for the
// queue depth, job failures and the upstream error rate (the REST GET proxy and the email
// provider). The worker has no HTTP server: every workerMetricsLogSeconds it writes the metrics
// as one "worker.metrics" log line.
import { workerMetricsLogSeconds } from '@livetables/contracts';
import type { Logger } from '@livetables/logger';
import {
  METRICS,
  createErrorTracker,
  createMetrics,
  logErrorSink,
  upstreamErrorRate,
  type ErrorTracker,
  type Metrics,
} from '@livetables/server-core';
import type { EmailProvider } from './email.js';

/** Jobs in one queue, as pg-boss last counted them. */
export interface QueueStats {
  readonly queue: string;
  /** Waiting to run (including those waiting for their start time). */
  readonly queued: number;
  readonly active: number;
  /** Failed jobs pg-boss still keeps (a rolling count of recent failures). */
  readonly failed: number;
}

export interface WorkerObservability {
  readonly metrics: Metrics;
  readonly errors: ErrorTracker;
}

/** The metrics the worker keeps. */
export const WORKER_METRICS = [
  METRICS.queueDepth,
  METRICS.jobFailures,
  METRICS.upstreamRequests,
  METRICS.errorsCaptured,
];

/** The upstreams the worker calls. */
export const WORKER_UPSTREAMS = ['http', 'email'] as const;

export const createWorkerObservability = (logger: Logger): WorkerObservability => {
  const metrics = createMetrics(WORKER_METRICS);
  return { metrics, errors: createErrorTracker({ sinks: [logErrorSink(logger)], metrics }) };
};

/** Sets worker_queue_depth for every queue and state. */
export const recordQueueDepth = (metrics: Metrics, stats: readonly QueueStats[]): void => {
  for (const { queue, queued, active, failed } of stats) {
    metrics.set(METRICS.queueDepth, queued, { queue, state: 'queued' });
    metrics.set(METRICS.queueDepth, active, { queue, state: 'active' });
    metrics.set(METRICS.queueDepth, failed, { queue, state: 'failed' });
  }
};

/**
 * The email provider with every call counted in upstream_requests_total{upstream="email"}: an
 * answer is ok (a refused address is the provider working), a failure that may succeed later
 * (`retry`), an unreadable bounce list or a thrown error is an error.
 */
export const instrumentEmailProvider = (
  provider: EmailProvider,
  metrics: Metrics,
): EmailProvider => {
  const count = (ok: boolean) => {
    metrics.increment(METRICS.upstreamRequests, {
      upstream: 'email',
      outcome: ok ? 'ok' : 'error',
    });
  };
  const counted = async <T>(call: () => Promise<T>, okOf: (result: T) => boolean): Promise<T> => {
    try {
      const result = await call();
      count(okOf(result));
      return result;
    } catch (error) {
      count(false);
      throw error;
    }
  };
  return {
    send: (email) =>
      counted(
        () => provider.send(email),
        (r) => r.ok || !r.retry,
      ),
    bounces: (since) =>
      counted(
        () => provider.bounces(since),
        (r) => r !== null,
      ),
  };
};

/** The metrics as one log line's fields: plain numbers, no labels from user data. */
export const workerMetricsSnapshot = (metrics: Metrics) => {
  const queueDepth: Record<string, Record<string, number>> = {};
  const jobFailures: Record<string, number> = {};
  for (const { definition, series } of metrics.snapshot()) {
    for (const { labels, value } of series) {
      if (typeof value !== 'number') continue;
      const queue = labels['queue'] ?? 'unknown';
      if (definition.name === METRICS.queueDepth.name) {
        queueDepth[queue] = { ...queueDepth[queue], [labels['state'] ?? 'unknown']: value };
      } else if (definition.name === METRICS.jobFailures.name) {
        jobFailures[queue] = value;
      }
    }
  }
  const upstream = Object.fromEntries(
    WORKER_UPSTREAMS.map((name) => [
      name,
      {
        ok: metrics.value(METRICS.upstreamRequests, { upstream: name, outcome: 'ok' }),
        error: metrics.value(METRICS.upstreamRequests, { upstream: name, outcome: 'error' }),
        errorRate: upstreamErrorRate(metrics, name),
      },
    ]),
  );
  return { queueDepth, jobFailures, upstream };
};

export interface MetricsReporter {
  /** Reads the queue depth and writes the "worker.metrics" line now. */
  report(): Promise<void>;
  /** Stops the timer and waits for a report in progress. */
  stop(): Promise<void>;
}

export interface MetricsReporterDeps {
  readonly stats: () => Promise<readonly QueueStats[]>;
  readonly observability: WorkerObservability;
  readonly logger: Logger;
  /** workerMetricsLogSeconds by default. */
  readonly intervalMillis?: number;
}

/** Writes the worker's metrics to the log every interval (not when the process exits early). */
export const startMetricsReporter = (deps: MetricsReporterDeps): MetricsReporter => {
  const { metrics, errors } = deps.observability;
  let running: Promise<void> = Promise.resolve();
  const report = (): Promise<void> => {
    running = (async () => {
      try {
        recordQueueDepth(metrics, await deps.stats());
      } catch (error) {
        errors.capture(error, 'worker', { operation: 'read queue depth' });
      }
      deps.logger.info(
        { event: 'worker.metrics', ...workerMetricsSnapshot(metrics) },
        'worker metrics',
      );
    })();
    return running;
  };
  const timer = setInterval(
    () => {
      void report();
    },
    deps.intervalMillis ?? workerMetricsLogSeconds * 1000,
  );
  timer.unref();
  return {
    report,
    stop: async () => {
      clearInterval(timer);
      await running;
    },
  };
};
