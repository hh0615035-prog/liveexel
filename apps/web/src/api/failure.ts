// Failures of an API request that never produced an error envelope. Together with the API's own
// ApiError they are everything a request can fail with; `describeError` (and so ErrorMessage)
// turns each of them into translated text.
import { RequestId, type ApiError } from '@livetables/contracts';

/** The request got no answer: offline, server down, timed out, or blocked by the browser (CORS). */
export interface NetworkFailure {
  readonly kind: 'network';
}

/**
 * The server answered with something that is not the contracts envelope (an HTML error page from
 * a proxy, a body that does not match the expected data). Only the status and the request ID
 * header are kept: nothing from the body ever reaches the screen.
 */
export interface BadResponseFailure {
  readonly kind: 'badResponse';
  readonly status: number;
  readonly requestId?: RequestId;
}

export type ClientFailure = NetworkFailure | BadResponseFailure;

/** What a failed request reports: the API's error, or a failure without an error envelope. */
export type ApiFailure = ApiError | ClientFailure;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOnlyKeys = (value: Readonly<Record<string, unknown>>, allowed: readonly string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));

/** Whether `value` is exactly a ClientFailure (no extra fields, valid request ID). */
export const isClientFailure = (value: unknown): value is ClientFailure => {
  if (!isRecord(value)) return false;
  if (value['kind'] === 'network') return hasOnlyKeys(value, ['kind']);
  if (value['kind'] !== 'badResponse') return false;
  const { status, requestId } = value;
  return (
    hasOnlyKeys(value, ['kind', 'status', 'requestId']) &&
    typeof status === 'number' &&
    Number.isInteger(status) &&
    (requestId === undefined || RequestId.safeParse(requestId).success)
  );
};
