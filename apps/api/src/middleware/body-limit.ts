import type { MessageKey } from '@livetables/contracts';
import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env.js';
import { errorResponse } from '../respond.js';

/**
 * Refuses a request body larger than `maxBytes` (by Content-Length, or while reading a body sent
 * without one) with VALIDATION `message` and `{ maxBytes }`, before anything parses it.
 */
export const limitBody = (maxBytes: number, message: MessageKey): MiddlewareHandler<AppEnv> =>
  createMiddleware<AppEnv>(async (c, next) => {
    let tooLarge = false;
    const check = bodyLimit({
      maxSize: maxBytes,
      onError: () => {
        tooLarge = true;
        return new Response(null, { status: 413 });
      },
    });
    await check(c, next);
    if (tooLarge) return errorResponse(c, 'VALIDATION', message, { maxBytes });
  });
