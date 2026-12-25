import {
  httpStatusByErrorCode,
  makeError,
  makeSuccess,
  type ErrorCode,
  type MessageKey,
} from '@livetables/contracts';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppEnv } from './app-env.js';

/** Answers with the shared error envelope and the HTTP status of its code. */
export const errorResponse = (c: Context<AppEnv>, code: ErrorCode, message: MessageKey): Response =>
  c.json(
    makeError({ code, message, requestId: c.get('requestId') }),
    // Every status in httpStatusByErrorCode is a 4xx or 5xx, so it always has a body.
    httpStatusByErrorCode[code] as ContentfulStatusCode,
  );

/** Answers 200 with the shared success envelope. */
export const successResponse = <T>(c: Context<AppEnv>, data: T): Response =>
  c.json(makeSuccess(data, c.get('requestId')), 200);
