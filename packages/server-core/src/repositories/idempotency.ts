import type { IdempotencyKey } from '@livetables/contracts';
import { z } from 'zod';
import { ANY_ROLE, actorIsMember, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { jsonb, sql } from '../db/sql.js';

/** SHA-256 of the request (method, path and body), as 64 lowercase hex digits. */
export const RequestHash = z.string().regex(/^[0-9a-f]{64}$/);

export type ClaimResult =
  /** First use of the key: run the mutation, then call completeIdempotencyKey. */
  | { readonly status: 'claimed' }
  /** The same request is still running (or crashed before completing). */
  | { readonly status: 'in_progress' }
  /** The same request ran before: answer with its stored response. */
  | { readonly status: 'completed'; readonly responseStatus: number; readonly body: unknown }
  /** The key was used for a different request. */
  | { readonly status: 'mismatch' }
  /** The actor is not a member of their workspace any more. */
  | { readonly status: 'forbidden' };

const KeyRow = z.object({
  request_hash: z.string(),
  response_status: z.int().nullable(),
  response_body: z.unknown(),
});

/**
 * Idempotency-Key bookkeeping (idempotency_keys), per user and workspace: a key of one user is
 * invisible to every other user.
 */
export const createIdempotencyRepository = (db: Database) => ({
  /** Claims `key` for the request with hash `requestHash`, or reports what happened to it. */
  claimIdempotencyKey: async (
    actor: Actor,
    key: IdempotencyKey,
    requestHash: string,
  ): Promise<ClaimResult> => {
    const hash = RequestHash.parse(requestHash);
    const member = actorIsMember(actor, ANY_ROLE);
    const claimed = await db.query(sql`
      INSERT INTO idempotency_keys (workspace_id, user_id, key, request_hash)
      SELECT ${actor.workspaceId}, ${actor.userId}, ${key}, ${hash}
      WHERE ${member}
      ON CONFLICT DO NOTHING
      RETURNING key`);
    if (claimed.length > 0) return { status: 'claimed' };

    const [raw] = await db.query(sql`
      SELECT k.request_hash, k.response_status, k.response_body
      FROM idempotency_keys k
      WHERE k.workspace_id = ${actor.workspaceId} AND k.user_id = ${actor.userId}
        AND k.key = ${key} AND ${member}`);
    if (raw === undefined) return { status: 'forbidden' };
    const row = KeyRow.parse(raw);
    if (row.request_hash !== hash) return { status: 'mismatch' };
    if (row.response_status === null) return { status: 'in_progress' };
    return { status: 'completed', responseStatus: row.response_status, body: row.response_body };
  },

  /** Stores the response of a claimed key. False when there is no such open claim. */
  completeIdempotencyKey: async (
    actor: Actor,
    key: IdempotencyKey,
    response: { readonly status: number; readonly body: unknown },
  ): Promise<boolean> => {
    const updated = await db.query(sql`
      UPDATE idempotency_keys k
      SET response_status = ${response.status},
        response_body = ${jsonb(response.body)}::jsonb,
        completed_at = now()
      WHERE k.workspace_id = ${actor.workspaceId} AND k.user_id = ${actor.userId}
        AND k.key = ${key} AND k.completed_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}
      RETURNING k.key`);
    return updated.length > 0;
  },

  /**
   * Gives up a claimed key that will never be completed (the request failed unexpectedly), so a
   * retry with the same key runs again. A completed key is never released. False when there is
   * no such open claim.
   */
  releaseIdempotencyKey: async (actor: Actor, key: IdempotencyKey): Promise<boolean> => {
    const released = await db.query(sql`
      DELETE FROM idempotency_keys k
      WHERE k.workspace_id = ${actor.workspaceId} AND k.user_id = ${actor.userId}
        AND k.key = ${key} AND k.completed_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}
      RETURNING k.key`);
    return released.length > 0;
  },
});

export type IdempotencyRepository = ReturnType<typeof createIdempotencyRepository>;
