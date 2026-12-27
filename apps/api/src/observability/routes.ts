import {
  ClientErrorReport,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  maxClientErrorReportBytes,
  type ClientErrorReceipt,
  type HealthCheck,
  type HealthReport,
  type HealthStatus,
  type ServiceStatus,
} from '@livetables/contracts';
import type { ErrorTracker, Metrics } from '@livetables/server-core';
import type { Context, Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env.js';
import { safeEqual } from '../auth/crypto.js';
import type { Guards } from '../auth/guards.js';
import { limitBody } from '../middleware/body-limit.js';
import type { RateLimiter } from '../rate-limit/rate-limiter.js';
import { readJsonBody } from '../request-body.js';
import { errorResponse, successResponse } from '../respond.js';

export interface ObservabilityRouteDeps {
  readonly guards: Guards;
  readonly metrics: Metrics;
  readonly errors: ErrorTracker;
  /** The database check of GET /health (pingDatabase in production). */
  readonly checkDatabase: () => Promise<HealthCheck>;
  /** DEGRADATION_BANNER, or null. */
  readonly degradationBanner: string | null;
  /** METRICS_TOKEN, or null (GET /metrics then answers 404). */
  readonly metricsToken: string | null;
  /** POST /client-errors per client IP. */
  readonly clientErrorLimiter: RateLimiter;
  /** The client IP, as the server adapter or a trusted proxy reports it (never a header). */
  readonly clientIp: (c: Context<AppEnv>) => string | undefined;
  readonly features: { readonly ai: boolean; readonly webhooks: boolean };
  /** When the process started, and the clock: epoch milliseconds. */
  readonly startedAt: number;
  readonly now: () => number;
}

const MS_PER_SECOND = 1000;
/** Unknown client IPs share one bucket (fail closed). */
const UNKNOWN_IP = 'unknown';
/** The Prometheus text exposition format. */
const METRICS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

/** The overall status: down with the database, degraded when it is slow or a banner is set. */
export const healthStatusOf = (database: HealthCheck, banner: boolean): HealthStatus => {
  if (database.status === 'down') return 'down';
  return database.status === 'degraded' || banner ? 'degraded' : 'ok';
};

/** The token of an `Authorization: Bearer <token>` header, or null. */
const bearerOf = (header: string | undefined): string | null => {
  const match = /^Bearer ([\x21-\x7e]+)$/.exec(header ?? '');
  return match?.[1] ?? null;
};

/**
 * Observability routes (P48), all without a session:
 * - GET /health: the extended health check (plain JSON for load balancers; 503 when down). No
 *   personal data and no counts.
 * - GET /status: the degradation banner (DEGRADATION_BANNER) the web app shows, or null.
 * - GET /metrics: Prometheus metrics, only with `Authorization: Bearer <METRICS_TOKEN>`; 404
 *   while METRICS_TOKEN is not set.
 * - POST /client-errors: one error report of the web app (scrubbed in the browser and again
 *   here), at most clientErrorReportsPerMinutePerIp per client IP. Idempotency-Key required, not
 *   stored: a repeated report is only a repeated log line.
 * None of them is cached.
 */
export const registerObservabilityRoutes = (app: Hono<AppEnv>, deps: ObservabilityRouteDeps) => {
  const { guards } = deps;

  app.get('/health', guards.allowAnonymous(), async (c) => {
    // pingDatabase never throws; any other check that does counts as a database that is down.
    const database = await deps
      .checkDatabase()
      .catch((): HealthCheck => ({ status: 'down', latencyMillis: 0 }));
    const banner = deps.degradationBanner !== null;
    const report: HealthReport = {
      status: healthStatusOf(database, banner),
      checks: { database },
      uptimeSeconds: Math.max(0, Math.floor((deps.now() - deps.startedAt) / MS_PER_SECOND)),
      features: { ...deps.features, metrics: deps.metricsToken !== null },
      degradationBanner: banner,
    };
    c.header('Cache-Control', 'no-store');
    return c.json(report, report.status === 'down' ? 503 : 200);
  });

  app.get('/status', guards.allowAnonymous(), (c) => {
    const status: ServiceStatus = { banner: deps.degradationBanner };
    c.header('Cache-Control', 'no-store');
    return successResponse(c, status);
  });

  app.get('/metrics', guards.allowAnonymous(), (c) => {
    if (deps.metricsToken === null) return errorResponse(c, 'NOT_FOUND', 'errors.notFound');
    const sent = bearerOf(c.req.header('Authorization'));
    if (sent === null || !safeEqual(sent, deps.metricsToken)) {
      c.header('WWW-Authenticate', 'Bearer');
      return errorResponse(c, 'UNAUTHENTICATED', 'errors.auth.required');
    }
    c.header('Cache-Control', 'no-store');
    c.header('Content-Type', METRICS_CONTENT_TYPE);
    return c.body(deps.metrics.render(), 200);
  });

  /** 429 with Retry-After when the client IP sent too many reports. */
  const limited = createMiddleware<AppEnv>(async (c, next) => {
    const decision = await deps.clientErrorLimiter.consume(
      `client-errors:${deps.clientIp(c) ?? UNKNOWN_IP}`,
    );
    if (!decision.allowed) {
      const retryAfter = Math.max(1, Math.ceil((decision.resetAtMs - deps.now()) / MS_PER_SECOND));
      c.header('Retry-After', String(retryAfter));
      return errorResponse(c, 'RATE_LIMITED', 'errors.rateLimited');
    }
    await next();
  });

  app.post(
    '/client-errors',
    guards.allowAnonymous(),
    limited,
    limitBody(maxClientErrorReportBytes, 'errors.validation'),
    async (c) => {
      if (!IdempotencyKey.safeParse(c.req.header(IDEMPOTENCY_KEY_HEADER)).success) {
        return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
      }
      const report = await readJsonBody(c, ClientErrorReport);
      if (report === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
      deps.errors.captureReport(
        {
          name: report.name,
          message: report.message,
          ...(report.stack === undefined ? {} : { stack: report.stack }),
        },
        'web',
        {
          requestId: c.get('requestId'),
          path: report.path,
          extra: { kind: report.kind, occurredAt: report.occurredAt },
        },
      );
      const receipt: ClientErrorReceipt = { received: true };
      return successResponse(c, receipt);
    },
  );
};
