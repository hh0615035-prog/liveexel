// Turns whatever a failed request produced into something a person can read: a message and a
// "what to do" line, both translation keys, plus the request ID for support. Only data that
// passes the contracts envelope schema (or is exactly one of the API client's own failures) is
// used; anything else (raw JSON, HTML error pages, thrown exceptions) becomes a generic message,
// so nothing raw ever reaches the screen.
import {
  ApiError,
  ErrorCode,
  ErrorEnvelope,
  type ErrorDetails,
  type RequestId,
} from '@livetables/contracts';
import { isClientFailure, type ClientFailure } from '../api/failure.js';
import { isMessageKey, type MessageKey, type MessageParams } from '../i18n/translate.js';

/**
 * An API error code; NETWORK or BAD_RESPONSE when the API client got no answer or no envelope;
 * UNKNOWN for anything else.
 */
export type DisplayErrorCode = ErrorCode | 'NETWORK' | 'BAD_RESPONSE' | 'UNKNOWN';

export interface DescribedError {
  readonly code: DisplayErrorCode;
  /** What went wrong. */
  readonly message: MessageKey;
  /** What the person can do about it. */
  readonly action: MessageKey;
  /** Values for the message's placeholders (from the error's details, scalars only). */
  readonly params: MessageParams;
  /** For support; absent when the failure has no envelope. */
  readonly requestId?: RequestId;
}

/** The human message and the "what to do" line for each code. */
export const ERROR_TEXT: Readonly<
  Record<DisplayErrorCode, { readonly message: MessageKey; readonly action: MessageKey }>
> = {
  VALIDATION: { message: 'error.validation.message', action: 'error.validation.action' },
  UNAUTHENTICATED: {
    message: 'error.unauthenticated.message',
    action: 'error.unauthenticated.action',
  },
  FORBIDDEN: { message: 'error.forbidden.message', action: 'error.forbidden.action' },
  NOT_FOUND: { message: 'error.notFound.message', action: 'error.notFound.action' },
  CONFLICT: { message: 'error.conflict.message', action: 'error.conflict.action' },
  RATE_LIMITED: { message: 'error.rateLimited.message', action: 'error.rateLimited.action' },
  BUDGET_EXCEEDED: {
    message: 'error.budgetExceeded.message',
    action: 'error.budgetExceeded.action',
  },
  UPSTREAM_FAILED: {
    message: 'error.upstreamFailed.message',
    action: 'error.upstreamFailed.action',
  },
  INTERNAL: { message: 'error.internal.message', action: 'error.internal.action' },
  NETWORK: { message: 'error.network.message', action: 'error.network.action' },
  BAD_RESPONSE: { message: 'error.badResponse.message', action: 'error.badResponse.action' },
  UNKNOWN: { message: 'error.unknown.message', action: 'error.unknown.action' },
};

/** Scalar details only: they can fill a placeholder; objects and arrays never show. */
const paramsOf = (details: ErrorDetails | undefined): MessageParams => {
  const params: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(details ?? {})) {
    if (typeof value === 'string' || typeof value === 'number') params[key] = value;
  }
  return params;
};

/** "What to do" lines for server messages whose code's general line would mislead. */
export const SERVER_MESSAGE_ACTIONS: Readonly<Partial<Record<MessageKey, MessageKey>>> = {
  'errors.csrf.invalid': 'error.csrf.action',
  'errors.auth.emailTaken': 'error.emailTaken.action',
  'errors.workbook.busy': 'error.rateLimited.action',
  'errors.invitations.wrongAccount': 'error.invitationWrongAccount.action',
  'errors.invitations.expired': 'error.invitationExpired.action',
  'errors.invitations.invalidLink': 'error.invitationExpired.action',
};

const fromApiError = (error: ApiError): DescribedError => {
  const text = ERROR_TEXT[error.code];
  // The server's message key is used when the app knows it; otherwise the code's message.
  const message = isMessageKey(error.message) ? error.message : text.message;
  return {
    code: error.code,
    message,
    action: SERVER_MESSAGE_ACTIONS[message] ?? text.action,
    params: paramsOf(error.details),
    requestId: error.requestId,
  };
};

const fromClientFailure = (failure: ClientFailure): DescribedError => {
  if (failure.kind === 'network') return { code: 'NETWORK', ...ERROR_TEXT.NETWORK, params: {} };
  const described: DescribedError = {
    code: 'BAD_RESPONSE',
    ...ERROR_TEXT.BAD_RESPONSE,
    params: {},
  };
  return failure.requestId === undefined
    ? described
    : { ...described, requestId: failure.requestId };
};

/**
 * Describes a failure: an ApiError, a whole error envelope `{ error }`, one of the API client's
 * own failures, or anything else (which is described as UNKNOWN, without showing any of it).
 */
export const describeError = (failure: unknown): DescribedError => {
  const envelope = ErrorEnvelope.safeParse(failure);
  if (envelope.success) return fromApiError(envelope.data.error);
  const error = ApiError.safeParse(failure);
  if (error.success) return fromApiError(error.data);
  if (isClientFailure(failure)) return fromClientFailure(failure);
  return { code: 'UNKNOWN', ...ERROR_TEXT.UNKNOWN, params: {} };
};

/** Every code the app can describe (the contract's codes, the client's own, then UNKNOWN). */
export const DISPLAY_ERROR_CODES: readonly DisplayErrorCode[] = [
  ...ErrorCode.options,
  'NETWORK',
  'BAD_RESPONSE',
  'UNKNOWN',
];
