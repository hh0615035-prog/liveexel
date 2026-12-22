import { z } from 'zod';
import { maxIdempotencyKeyLength, minIdempotencyKeyLength } from './limits.js';

/** Header every mutating request must send. Header names are case-insensitive in HTTP. */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';

/**
 * Value of the `Idempotency-Key` header: a client-generated random string (a UUID is ideal),
 * letters, digits, "_" and "-" only, between `minIdempotencyKeyLength` and
 * `maxIdempotencyKeyLength` characters. Retries of the same mutation reuse the same key.
 */
export const IdempotencyKey = z
  .string()
  .min(minIdempotencyKeyLength)
  .max(maxIdempotencyKeyLength)
  .regex(/^[A-Za-z0-9_-]+$/)
  .brand<'IdempotencyKey'>();
export type IdempotencyKey = z.infer<typeof IdempotencyKey>;
