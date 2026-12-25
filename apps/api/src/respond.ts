import {
  httpStatusByErrorCode,
  makeError,
  makeSuccess,
  type ErrorCode,
  type ErrorDetails,
  type MessageKey,
} from '@livetables/contracts';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppEnv } from './app-env.js';

/** The HTTP status of an error code. Every one is a 4xx or 5xx, so it always has a body. */
export const statusOf = (code: ErrorCode): ContentfulStatusCode =>
  httpStatusByErrorCode[code] as ContentfulStatusCode;

/**
 * Answers with the shared error envelope and the HTTP status of its code. `details` must be
 * JSON (machine-readable data, never secrets).
 */
export const errorResponse = (
  c: Context<AppEnv>,
  code: ErrorCode,
  message: MessageKey,
  details?: ErrorDetails,
): Response =>
  c.json(
    makeError({
      code,
      message,
      requestId: c.get('requestId'),
      ...(details === undefined ? {} : { details }),
    }),
    statusOf(code),
  );

/** Answers 200 with the shared success envelope. */
export const successResponse = <T>(c: Context<AppEnv>, data: T): Response =>
  c.json(makeSuccess(data, c.get('requestId')), 200);
