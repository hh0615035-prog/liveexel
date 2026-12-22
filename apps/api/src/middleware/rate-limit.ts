import { makeError } from '@livetables/contracts';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env.js';
import type { RateLimitDecision, RateLimiter } from '../rate-limit/rate-limiter.js';

export interface RateLimitOptions {
  /** Limiter for requests per client IP. */
  readonly byIp: RateLimiter;
  /** Limiter for requests per signed-in user. */
  readonly byUser: RateLimiter;
  /**
   * The client IP, as the server adapter or a trusted proxy reports it. Never read it from a
   * client-controlled header. Unknown IPs share one bucket (fail closed).
   */
  readonly clientIp: (c: Context<AppEnv>) => string | undefined;
  /** The signed-in user's ID, or undefined for anonymous requests. */
  readonly userId: (c: Context<AppEnv>) => string | undefined;
  /** Injected clock (epoch milliseconds). */
  readonly now: () => number;
}

const UNKNOWN_IP = 'unknown';
const MS_PER_SECOND = 1000;

/**
 * Counts every request against its client IP and, when signed in, against its user. Over either
 * limit: 429 with the error envelope and Retry-After.
 */
export const rateLimit = (options: RateLimitOptions) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const decisions: RateLimitDecision[] = [
      await options.byIp.consume(`ip:${options.clientIp(c) ?? UNKNOWN_IP}`),
    ];
    const user = options.userId(c);
    if (user !== undefined) decisions.push(await options.byUser.consume(`user:${user}`));

    const denied = decisions.find((decision) => !decision.allowed);
    if (denied !== undefined) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((denied.resetAtMs - options.now()) / MS_PER_SECOND),
      );
      c.header('Retry-After', String(retryAfterSeconds));
      return c.json(
        makeError({
          code: 'RATE_LIMITED',
          message: 'errors.rateLimited',
          requestId: c.get('requestId'),
        }),
        429,
      );
    }
    await next();
  });
