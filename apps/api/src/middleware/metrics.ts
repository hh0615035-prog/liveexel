import { METRICS, statusClassOf, type Metrics } from '@livetables/server-core';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { matchedRoutes } from 'hono/route';
import type { AppEnv } from '../app-env.js';

/** Label of requests no route matched (unknown paths, refusals before routing). */
export const UNMATCHED_ROUTE = 'unmatched';

/**
 * The route pattern that answered ("/workbooks/:id"), never the raw path: paths carry IDs and
 * tokens, and every distinct label value is a new series kept in memory.
 */
export const routePatternOf = (c: Context<AppEnv>): string => {
  const route = matchedRoutes(c)
    .filter((r) => r.method !== 'ALL')
    .at(-1);
  return route?.path ?? UNMATCHED_ROUTE;
};

/**
 * Counts every response by status class (http_responses_total) and records its latency by
 * method, route pattern and status class (http_request_duration_ms). `clock` is in milliseconds
 * (performance.now in production).
 */
export const requestMetrics = (metrics: Metrics, clock: () => number) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const started = clock();
    await next();
    const status = statusClassOf(c.res.status);
    metrics.increment(METRICS.responses, { status });
    metrics.observe(METRICS.requestDuration, Math.max(0, clock() - started), {
      method: c.req.method,
      route: routePatternOf(c),
      status,
    });
  });
