import { makeError, type IdGenerator } from '@livetables/contracts';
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
  app.onError((_error, c) =>
    c.json(
      makeError({ code: 'INTERNAL', message: 'errors.internal', requestId: c.get('requestId') }),
      500,
    ),
  );

  return app;
};
