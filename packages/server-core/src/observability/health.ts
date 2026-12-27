// The database check of GET /health (P48) and the upstream instrumentation of the REST GET
// proxy, shared by apps/api and apps/worker.
import {
  healthDatabaseSlowMillis,
  healthDatabaseTimeoutMillis,
  type HealthCheck,
  type ProxyErrorCode,
} from '@livetables/contracts';
import type { Queryable } from '../db/database.js';
import { sql } from '../db/sql.js';
import type { Proxy, ProxyResult } from '../proxy/proxy.js';
import { METRICS, type Metrics } from './metrics.js';

export interface PingOptions {
  /** Clock, epoch milliseconds. */
  readonly now: () => number;
  readonly timeoutMillis?: number;
  readonly slowMillis?: number;
}

/**
 * Runs `SELECT 1`: ok when it answers within healthDatabaseSlowMillis, degraded when slower,
 * down when it fails or takes longer than healthDatabaseTimeoutMillis.
 */
export const pingDatabase = async (db: Queryable, options: PingOptions): Promise<HealthCheck> => {
  const started = options.now();
  const timeout = options.timeoutMillis ?? healthDatabaseTimeoutMillis;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      resolve('timeout');
    }, timeout);
    timer.unref?.();
  });
  try {
    const answer = await Promise.race([db.query(sql`SELECT 1 AS ok`), timedOut]);
    const latencyMillis = Math.max(0, options.now() - started);
    if (answer === 'timeout') return { status: 'down', latencyMillis };
    const slow = latencyMillis > (options.slowMillis ?? healthDatabaseSlowMillis);
    return { status: slow ? 'degraded' : 'ok', latencyMillis };
  } catch {
    return { status: 'down', latencyMillis: Math.max(0, options.now() - started) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

/** Proxy errors raised before any call leaves the server: the request's fault, not the upstream's. */
const REFUSED: ReadonlySet<ProxyErrorCode> = new Set([
  'INVALID_URL',
  'HTTPS_REQUIRED',
  'CREDENTIALS_IN_URL',
  'PORT_NOT_ALLOWED',
  'BLOCKED_ADDRESS',
  'RATE_LIMITED',
  'SECRET_NOT_FOUND',
  'SECRET_UNAVAILABLE',
  'INVALID_HEADERS',
]);

/**
 * How a proxy call counts as an upstream request: ok (an answer below 500), error (no usable
 * answer, a 5xx, or a stale cached copy served because the call failed), or none when no call
 * left the server (refused by the proxy, or answered fresh from the cache).
 */
export const proxyUpstreamOutcome = (result: ProxyResult): 'ok' | 'error' | null => {
  if (!result.ok) return REFUSED.has(result.error) ? null : 'error';
  if (result.cached === 'hit') return null;
  if (result.cached === 'stale') return 'error';
  return result.status >= 500 ? 'error' : 'ok';
};

/** The proxy with every call counted in upstream_requests_total{upstream="http"}. */
export const instrumentProxy = <P extends Pick<Proxy, 'get'>>(proxy: P, metrics: Metrics): P => ({
  ...proxy,
  get: async (...args: Parameters<Proxy['get']>) => {
    const result = await proxy.get(...args);
    const outcome = proxyUpstreamOutcome(result);
    if (outcome !== null)
      metrics.increment(METRICS.upstreamRequests, { upstream: 'http', outcome });
    return result;
  },
});
