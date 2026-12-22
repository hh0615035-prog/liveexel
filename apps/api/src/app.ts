import { makeError, type IdGenerator } from '@livetables/contracts';
import type { Logger } from '@livetables/logger';
import { Hono } from 'hono';
import type { AppEnv } from './app-env.js';
import { cors } from './middleware/cors.js';
import { rateLimit, type RateLimitOptions } from './middleware/rate-limit.js';
import { requestId } from './middleware/request-id.js';
import { securityHeaders } from './middleware/security-headers.js';

export interface AppDeps {
  /** CORS allowlist (CORS_ALLOWED_ORIGINS). */
  readonly allowedOrigins: readonly string[];
  /** Source of request IDs (crypto.randomUUID in production, a counter in tests). */
  readonly generateId: IdGenerator;
  readonly rateLimit: RateLimitOptions;
  /** Redacting logger from @livetables/logger; unhandled errors are logged here. */
  readonly logger: Logger;
}

/**
 * Builds the API. Middleware order matters: the request ID comes first so every response and
 * error carries it; security headers wrap everything, errors included; CORS rejects foreign
 * origins before any work; rate limiting runs before routes.
 */
export const createApp = (deps: AppDeps) => {
  const app = new Hono<AppEnv>();

  app.use(requestId(deps.generateId));
  app.use(securityHeaders());
  app.use(cors(deps.allowedOrigins));
  app.use(rateLimit(deps.rateLimit));

  app.get('/health', (c) => c.json({ status: 'ok' }));

  app.notFound((c) =>
    c.json(
      makeError({ code: 'NOT_FOUND', message: 'errors.notFound', requestId: c.get('requestId') }),
      404,
    ),
  );
  app.onError((error, c) => {
    const requestId = c.get('requestId');
    // The client only gets the generic envelope; details go to the (redacted) log, keyed by the
    // request ID the client sees. The path excludes the query string, which may carry tokens.
    deps.logger.error(
      { err: error, requestId, method: c.req.method, path: c.req.path },
      'unhandled error',
    );
    return c.json(makeError({ code: 'INTERNAL', message: 'errors.internal', requestId }), 500);
  });

  return app;
};
