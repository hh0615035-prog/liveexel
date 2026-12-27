// Test support only (excluded from the build): observability dependencies of test apps.
import type { HealthCheck } from '@livetables/contracts';
import type { Logger } from '@livetables/logger';
import { createErrorTracker, createMetrics, logErrorSink } from '@livetables/server-core';
import type { ObservabilityDeps } from '../app.js';
import { createInMemoryRateLimiter } from '../rate-limit/rate-limiter.js';
import { createMemoryProductEventStore } from './memory-product-event-store.js';

export interface TestObservabilityOptions {
  readonly logger: Logger;
  /** Clock of the rate limiter and the uptime, epoch milliseconds. */
  readonly now?: () => number;
  /** DEGRADATION_BANNER. Default none. */
  readonly degradationBanner?: string | null;
  /** METRICS_TOKEN. Default none. */
  readonly metricsToken?: string | null;
  /** Reports to POST /client-errors per client IP per minute. Default 1000. */
  readonly clientErrorLimit?: number;
}

/** Observability with in-memory product events and a settable database check. */
export const testObservability = ({
  logger,
  now = () => 0,
  degradationBanner = null,
  metricsToken = null,
  clientErrorLimit = 1000,
}: TestObservabilityOptions) => {
  const metrics = createMetrics();
  const productEvents = createMemoryProductEventStore();
  const database: { check: HealthCheck | 'throw' } = {
    check: { status: 'ok', latencyMillis: 2 },
  };
  /** Milliseconds each request takes on the latency clock. */
  const latency = { ms: 0, elapsed: 0 };
  const deps: ObservabilityDeps = {
    metrics,
    errors: createErrorTracker({ sinks: [logErrorSink(logger)], metrics }),
    productEvents: productEvents.store,
    checkDatabase: () =>
      database.check === 'throw'
        ? Promise.reject(new Error('database check failed'))
        : Promise.resolve(database.check),
    degradationBanner,
    metricsToken,
    clientErrorLimiter: createInMemoryRateLimiter({
      limit: clientErrorLimit,
      windowMs: 60_000,
      maxKeys: 100,
      now,
    }),
    startedAt: now(),
    clock: () => (latency.elapsed += latency.ms),
  };
  return { deps, metrics, productEvents, database, latency };
};
