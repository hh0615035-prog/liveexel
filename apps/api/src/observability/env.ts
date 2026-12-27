import type { ApiEnv } from '@livetables/contracts/server-env';
import type { Logger } from '@livetables/logger';
import {
  createErrorTracker,
  createMetrics,
  logErrorSink,
  pingDatabase,
  type Queryable,
} from '@livetables/server-core';
import type { ObservabilityDeps } from '../app.js';
import type { RateLimiter } from '../rate-limit/rate-limiter.js';
import type { ProductEventStore } from './product-events.js';

export interface ObservabilityRuntime {
  /** The database GET /health checks. */
  readonly db: Queryable;
  readonly productEvents: ProductEventStore;
  /** Error tracking writes its reports here (redacted). */
  readonly logger: Logger;
  /** Reports to POST /client-errors per client IP (clientErrorReportsPerMinutePerIp). */
  readonly clientErrorLimiter: RateLimiter;
  /** Clock, epoch milliseconds. */
  readonly now: () => number;
  /** Milliseconds for request latency; performance.now by default. */
  readonly clock?: () => number;
}

/**
 * Observability from the validated environment: error tracking to the log (scrubbed, then
 * redacted), metrics in memory, the degradation banner (DEGRADATION_BANNER) and the metrics
 * token (METRICS_TOKEN; without it GET /metrics answers 404).
 */
export const observabilityFromEnv = (
  env: ApiEnv,
  runtime: ObservabilityRuntime,
): ObservabilityDeps => {
  const metrics = createMetrics();
  return {
    metrics,
    errors: createErrorTracker({ sinks: [logErrorSink(runtime.logger)], metrics }),
    productEvents: runtime.productEvents,
    checkDatabase: () => pingDatabase(runtime.db, { now: runtime.now }),
    degradationBanner: env.DEGRADATION_BANNER ?? null,
    metricsToken: env.METRICS_TOKEN ?? null,
    clientErrorLimiter: runtime.clientErrorLimiter,
    startedAt: runtime.now(),
    clock: runtime.clock ?? (() => performance.now()),
  };
};
