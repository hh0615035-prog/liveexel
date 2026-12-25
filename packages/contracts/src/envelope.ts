import { z } from 'zod';
import { RequestId } from './ids.js';
import { maxMessageKeyLength } from './limits.js';

/**
 * Response header carrying the server-generated request ID of every API response, the same ID as
 * the envelope's `requestId` (readable by allowed browser origins).
 */
export const REQUEST_ID_HEADER = 'X-Request-Id';

/** Closed set of API error codes. Adding a code is a contract change. */
export const ErrorCode = z.enum([
  'VALIDATION',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'BUDGET_EXCEEDED',
  'UPSTREAM_FAILED',
  'INTERNAL',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** HTTP status for each error code. */
export const httpStatusByErrorCode: Readonly<Record<ErrorCode, number>> = Object.freeze({
  VALIDATION: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  /** A run hit a limit (steps, time, iterations): the request was valid but cannot complete. */
  BUDGET_EXCEEDED: 422,
  /** An external API the host called failed or answered badly. */
  UPSTREAM_FAILED: 502,
  INTERNAL: 500,
});

/**
 * An i18n message key such as "errors.workbook.revisionConflict": dot-separated camelCase
 * segments, at least two. Never raw English: the client translates the key.
 */
export const MessageKey = z
  .string()
  .max(maxMessageKeyLength)
  .regex(/^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/);
export type MessageKey = z.infer<typeof MessageKey>;

/** Extra machine-readable data (field paths, i18n parameters). JSON values only. */
export const ErrorDetails = z.record(z.string(), z.json());
export type ErrorDetails = z.infer<typeof ErrorDetails>;

export const ApiError = z
  .object({
    code: ErrorCode,
    message: MessageKey,
    details: ErrorDetails.optional(),
    requestId: RequestId,
  })
  .strict();
export type ApiError = z.infer<typeof ApiError>;

/** The only error shape the API returns: `{ error: { code, message, details?, requestId } }`. */
export const ErrorEnvelope = z.object({ error: ApiError }).strict();
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;

/** Schema of a success envelope `{ data, requestId }` whose data matches `data`. */
export const successEnvelope = <T extends z.ZodType>(data: T) =>
  z.object({ data, requestId: RequestId }).strict();

export interface SuccessEnvelope<T> {
  readonly data: T;
  readonly requestId: RequestId;
}

/** Schema of any API response body: a success envelope with this data, or an error envelope. */
export const envelope = <T extends z.ZodType>(data: T) =>
  z.union([successEnvelope(data), ErrorEnvelope]);

export type Envelope<T> = SuccessEnvelope<T> | ErrorEnvelope;

/**
 * Builds an error envelope.
 * @throws ZodError if the message is not an i18n key, or any field is invalid.
 */
export const makeError = (error: z.input<typeof ApiError>): ErrorEnvelope =>
  ErrorEnvelope.parse({ error });

/** Builds a success envelope. */
export const makeSuccess = <T>(data: T, requestId: RequestId): SuccessEnvelope<T> => ({
  data,
  requestId,
});

/** A success envelope before its data is checked: `data` must be present and be JSON. */
const successShell = z.object({ data: z.json(), requestId: RequestId }).strict();

/**
 * Parses an API response body (already JSON-decoded). Tell the two cases apart with
 * `'error' in result`.
 * @throws ZodError if the body is neither a valid error envelope nor a valid success envelope
 * whose `data` matches `dataSchema`.
 */
export const parseEnvelope = <T extends z.ZodType>(
  dataSchema: T,
  body: unknown,
): Envelope<z.output<T>> => {
  const error = ErrorEnvelope.safeParse(body);
  if (error.success) return error.data;
  const success = successShell.parse(body);
  return { data: dataSchema.parse(success.data), requestId: success.requestId };
};
