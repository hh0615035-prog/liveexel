import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env.js';

/** Two years, the usual HSTS value. */
const HSTS_MAX_AGE_SECONDS = 63_072_000;

/**
 * Security headers on every API response, errors included. The API only serves JSON, so the
 * Content-Security-Policy allows nothing at all.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Strict-Transport-Security': `max-age=${String(HSTS_MAX_AGE_SECONDS)}; includeSubDomains`,
  'Content-Security-Policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

export const securityHeaders = () =>
  createMiddleware<AppEnv>(async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.res.headers.set(name, value);
  });
