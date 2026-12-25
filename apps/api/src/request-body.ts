import { IDEMPOTENCY_KEY_HEADER, IdempotencyKey } from '@livetables/contracts';
import type { Context } from 'hono';
import type { AppEnv } from './app-env.js';

/** A zod-like schema: anything with `safeParse`. */
interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

/**
 * The JSON body validated by `schema`, or null when it is not JSON (by Content-Type), cannot be
 * parsed, or does not match. Requiring the JSON content type also keeps plain HTML forms from
 * other sites out.
 */
export const readJsonBody = async <T>(c: Context<AppEnv>, schema: Schema<T>): Promise<T | null> => {
  const type = c.req.header('Content-Type') ?? '';
  if (!/^application\/json\s*(;|$)/i.test(type)) return null;
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return null;
  }
  const parsed = schema.safeParse(body);
  return parsed.success ? parsed.data : null;
};

/** Whether the request carries a well-formed Idempotency-Key header (AGENTS.md invariant 7). */
export const hasIdempotencyKey = (c: Context<AppEnv>): boolean =>
  IdempotencyKey.safeParse(c.req.header(IDEMPOTENCY_KEY_HEADER)).success;
