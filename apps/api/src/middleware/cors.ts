import { CSRF_TOKEN_HEADER, IDEMPOTENCY_KEY_HEADER, makeError } from '@livetables/contracts';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env.js';
import { REQUEST_ID_HEADER } from './request-id.js';

const ALLOWED_METHODS = 'GET, POST, PUT, PATCH, DELETE';
const ALLOWED_HEADERS = ['Content-Type', IDEMPOTENCY_KEY_HEADER, CSRF_TOKEN_HEADER].join(', ');
/** How long browsers may cache a preflight answer. */
const PREFLIGHT_MAX_AGE_SECONDS = 600;

/**
 * Strict CORS: a request with an Origin header is answered only if that exact origin is in the
 * allowlist; any other origin (including "null") gets 403 with the error envelope, preflight
 * or not. Requests without an Origin header (same-origin, server-to-server) pass through.
 * Allowed origins may send credentials (the session cookie); that is why the list is exact.
 */
export const cors = (allowedOrigins: readonly string[]) => {
  const allowed = new Set(allowedOrigins);

  return createMiddleware<AppEnv>(async (c, next) => {
    const origin = c.req.header('Origin');
    c.header('Vary', 'Origin', { append: true });
    if (origin === undefined) {
      await next();
      return;
    }

    if (!allowed.has(origin)) {
      return c.json(
        makeError({
          code: 'FORBIDDEN',
          message: 'errors.cors.originNotAllowed',
          requestId: c.get('requestId'),
        }),
        403,
      );
    }

    c.header('Access-Control-Allow-Origin', origin);
    c.header('Access-Control-Allow-Credentials', 'true');
    c.header('Access-Control-Expose-Headers', REQUEST_ID_HEADER);

    if (c.req.method === 'OPTIONS') {
      c.header('Access-Control-Allow-Methods', ALLOWED_METHODS);
      c.header('Access-Control-Allow-Headers', ALLOWED_HEADERS);
      c.header('Access-Control-Max-Age', String(PREFLIGHT_MAX_AGE_SECONDS));
      return c.body(null, 204);
    }

    await next();
  });
};
