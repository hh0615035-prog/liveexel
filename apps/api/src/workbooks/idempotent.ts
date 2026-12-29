// Idempotency-Key handling for mutations whose result must be stored (AGENTS.md invariant 7):
// the first request with a key runs and its response is stored; a retry with the same key and
// the same request gets the stored response again instead of running twice.
import {
  ErrorEnvelope,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  makeError,
  makeSuccess,
  type ErrorCode,
  type ErrorDetails,
  type MessageKey,
  type RequestId,
  type SuccessEnvelope,
} from '@livetables/contracts';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppEnv } from '../app-env.js';
import { sha256Hex } from '../auth/crypto.js';
import { errorResponse, statusOf } from '../respond.js';
import type { WorkbookStore } from './store.js';

/** Response header set on a replayed (stored) response. */
export const IDEMPOTENT_REPLAY_HEADER = 'Idempotency-Replayed';

/** A response before it is sent, so it can be stored. */
export interface Outcome {
  readonly status: ContentfulStatusCode;
  readonly body: SuccessEnvelope<unknown> | ErrorEnvelope;
  /** Nothing was changed and the same request may work soon: not stored, the key stays usable. */
  readonly runAgain?: true;
}

export type IdempotencyStore = Pick<
  WorkbookStore,
  'claimIdempotencyKey' | 'completeIdempotencyKey' | 'releaseIdempotencyKey'
>;

export const failure = (
  c: Context<AppEnv>,
  code: ErrorCode,
  message: MessageKey,
  details?: ErrorDetails,
): Outcome => ({
  status: statusOf(code),
  body: makeError({
    code,
    message,
    requestId: c.get('requestId'),
    ...(details === undefined ? {} : { details }),
  }),
});

export const success = <T>(c: Context<AppEnv>, data: T): Outcome => ({
  status: 200,
  body: makeSuccess(data, c.get('requestId')),
});

/**
 * The answer when other writes got in between on every attempt (maxValueWriteAttempts): nothing
 * was saved, and no other user changed the workbook, so this is not a revision conflict. The
 * client sends the same request again with the same key.
 */
export const workbookBusy = (c: Context<AppEnv>): Outcome => ({
  ...failure(c, 'CONFLICT', 'errors.workbook.busy'),
  runAgain: true,
});

/** The stored envelope with the request ID of the request that replays it. */
const replayed = (stored: unknown, requestId: RequestId): Outcome['body'] => {
  const error = ErrorEnvelope.safeParse(stored);
  if (error.success) return makeError({ ...error.data.error, requestId });
  if (typeof stored === 'object' && stored !== null && 'data' in stored) {
    return makeSuccess(stored.data, requestId);
  }
  throw new Error('stored idempotent response is not an envelope');
};

/**
 * Runs `work` once per Idempotency-Key. The request is identified by its method, path and raw
 * body (SHA-256); `work` gets the raw body, already read. A key reused for another request is
 * refused; a key whose request is still running is a CONFLICT. When `work` throws or its outcome
 * says `runAgain`, the claim is released so a retry runs again; any other response it returns,
 * errors included, is stored.
 */
export const runIdempotent = async (
  c: Context<AppEnv>,
  store: IdempotencyStore,
  work: (rawBody: string) => Promise<Outcome>,
): Promise<Response> => {
  const key = IdempotencyKey.safeParse(c.req.header(IDEMPOTENCY_KEY_HEADER));
  if (!key.success) return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
  const actor = c.get('actor');
  const raw = await c.req.text();
  const hash = sha256Hex(`${c.req.method}\n${c.req.path}\n${raw}`);

  const claim = await store.claimIdempotencyKey(actor, key.data, hash);
  switch (claim.status) {
    case 'forbidden':
      return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
    case 'mismatch':
      return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.reused');
    case 'in_progress':
      return errorResponse(c, 'CONFLICT', 'errors.idempotencyKey.inProgress');
    case 'completed':
      c.header(IDEMPOTENT_REPLAY_HEADER, 'true');
      // Only responses of runIdempotent are stored, and their statuses all have a body.
      return c.json(
        replayed(claim.body, c.get('requestId')),
        claim.responseStatus as ContentfulStatusCode,
      );
    case 'claimed':
      break;
  }

  let outcome: Outcome;
  try {
    outcome = await work(raw);
  } catch (error) {
    await store.releaseIdempotencyKey(actor, key.data);
    throw error;
  }
  if (outcome.runAgain === true) {
    await store.releaseIdempotencyKey(actor, key.data);
  } else {
    await store.completeIdempotencyKey(actor, key.data, {
      status: outcome.status,
      body: outcome.body,
    });
  }
  return c.json(outcome.body, outcome.status);
};

/**
 * The raw body parsed as JSON and validated by `schema`, or null when the request is not JSON
 * (by Content-Type), cannot be parsed, or does not match.
 */
export const parseJsonBody = <T>(
  c: Context<AppEnv>,
  raw: string,
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
): T | null => {
  const type = c.req.header('Content-Type') ?? '';
  if (!/^application\/json\s*(;|$)/i.test(type)) return null;
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = schema.safeParse(body);
  return parsed.success ? parsed.data : null;
};
