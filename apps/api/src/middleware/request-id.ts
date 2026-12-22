import { RequestId, newId, type IdGenerator } from '@livetables/contracts';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env.js';

export const REQUEST_ID_HEADER = 'X-Request-Id';

/**
 * Gives every request a fresh server-generated ID (a client-sent X-Request-Id is ignored, so it
 * cannot be spoofed into logs), stores it on the context and returns it as X-Request-Id.
 */
export const requestId = (generate: IdGenerator) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const id = newId(RequestId, generate);
    c.set('requestId', id);
    await next();
    c.res.headers.set(REQUEST_ID_HEADER, id);
  });
