import { IdempotencyKey, OperationId, UtcDateTime } from '@livetables/contracts';
import type { IdentitySource } from './history.js';

/**
 * IDs and timestamps for new operations from the given sources (a random UUID and the system
 * clock in the browser, fixed ones in tests). Both are checked against the contracts.
 */
export const identitySource =
  (newId: () => string, now: () => Date): IdentitySource =>
  () => ({ id: OperationId.parse(newId()), at: UtcDateTime.parse(now().toISOString()) });

/** The browser's source: `crypto.randomUUID` and the current time. */
export const browserIdentity: IdentitySource = identitySource(
  () => crypto.randomUUID(),
  () => new Date(),
);

/** IDs of new rows, columns and cells in the browser: random UUIDs. */
export const browserIds = (): string => crypto.randomUUID();

/** A new Idempotency-Key for a batch of changes sent to the server: a random UUID. */
export const browserIdempotencyKey = (): IdempotencyKey =>
  IdempotencyKey.parse(crypto.randomUUID());
