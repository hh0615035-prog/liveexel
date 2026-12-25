import {
  CellValue,
  ProxyTestRequest,
  maxProxyHeaderValueLength,
  maxProxyHeaders,
  maxProxyPreviewBytes,
  maxProxyUrlLength,
  proxyErrorMessageKey,
  type ErrorCode,
  type ProxyContentType,
  type ProxyErrorCode,
  type ProxyTestResult,
} from '@livetables/contracts';
import { WRITER_ROLES } from '@livetables/server-core';
import type { Proxy } from '@livetables/server-core/proxy';
import type { Hono } from 'hono';
import type { AppEnv } from '../app-env.js';
import type { Guards } from '../auth/guards.js';
import { limitBody } from '../middleware/body-limit.js';
import { readJsonBody } from '../request-body.js';
import { errorResponse, successResponse } from '../respond.js';

export interface ProxyRouteDeps {
  /** The server's outbound proxy (packages/server-core/src/proxy). */
  readonly proxy: Pick<Proxy, 'get'>;
  readonly guards: Guards;
}

/**
 * Largest request body: the URL and every header value at most 6 bytes a character once
 * JSON-escaped (`\uXXXX`), plus room for header names, the secretRef and the JSON around them.
 */
export const maxProxyTestBodyBytes =
  (maxProxyUrlLength + maxProxyHeaders * maxProxyHeaderValueLength) * 6 + 4_096;

/** The API error code a proxy failure is reported as. */
export const errorCodeOfProxyError = (error: ProxyErrorCode): ErrorCode => {
  switch (error) {
    case 'INVALID_URL':
    case 'HTTPS_REQUIRED':
    case 'CREDENTIALS_IN_URL':
    case 'PORT_NOT_ALLOWED':
    case 'BLOCKED_ADDRESS':
    case 'INVALID_HEADERS':
      return 'VALIDATION';
    case 'RATE_LIMITED':
      return 'RATE_LIMITED';
    case 'SECRET_NOT_FOUND':
      return 'NOT_FOUND';
    case 'SECRET_UNAVAILABLE':
      // The secret's key is gone: it must be entered again (docs/runbook.md).
      return 'CONFLICT';
    case 'DNS_FAILED':
    case 'CONNECT_TIMEOUT':
    case 'TIMEOUT':
    case 'CONNECTION_FAILED':
    case 'TOO_MANY_REDIRECTS':
    case 'BAD_REDIRECT':
    case 'RESPONSE_TOO_LARGE':
    case 'UNSUPPORTED_CONTENT_TYPE':
      return 'UPSTREAM_FAILED';
  }
};

/** The first `maxBytes` bytes of a text, never cutting a character in half. */
export const cutToBytes = (text: string, maxBytes: number): string => {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  // Back off continuation bytes (10xxxxxx) so the cut falls on a character boundary.
  let end = maxBytes;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
};

const parseJson = (
  text: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
};

/**
 * What the editor shows for a test response: a size-limited preview (JSON pretty-printed) and,
 * for a successful response that fits the preview, the value to save as the block's sample.
 */
export const testResultOf = (
  status: number,
  contentType: ProxyContentType,
  body: string,
): ProxyTestResult => {
  const parsed = contentType === 'json' ? parseJson(body) : { ok: false as const };
  const text = parsed.ok ? JSON.stringify(parsed.value, null, 2) : body;
  const truncated = Buffer.byteLength(text, 'utf8') > maxProxyPreviewBytes;
  const succeeded = status >= 200 && status < 300;
  let sample: CellValue | null = null;
  if (succeeded && !truncated) {
    const candidate: unknown = parsed.ok
      ? { type: 'json', value: parsed.value }
      : contentType === 'json'
        ? null
        : { type: 'text', value: body };
    const checked = CellValue.safeParse(candidate);
    sample = checked.success ? checked.data : null;
  }
  return {
    status,
    contentType,
    preview: truncated ? cutToBytes(text, maxProxyPreviewBytes) : text,
    truncated,
    sample,
  };
};

/**
 * POST /proxy/test: runs one GET through the proxy for the httpGet block form's "Test request"
 * button (admins and members: the people who edit blocks). The secret, if any, is injected by the
 * proxy on the server and never comes back: not in the preview, not in an error. Not cached, so
 * the user sees what the API answers now. It changes nothing, so it needs no Idempotency-Key.
 */
export const registerProxyRoutes = (app: Hono<AppEnv>, deps: ProxyRouteDeps) => {
  app.post(
    '/proxy/test',
    deps.guards.requireRole(WRITER_ROLES),
    limitBody(maxProxyTestBodyBytes, 'errors.proxy.invalid'),
    async (c) => {
      const body = await readJsonBody(c, ProxyTestRequest);
      if (body === null) return errorResponse(c, 'VALIDATION', 'errors.proxy.invalid');
      const result = await deps.proxy.get(c.get('actor'), {
        url: body.url,
        ...(body.secretRef === undefined ? {} : { secretRef: body.secretRef }),
        ...(body.headers === undefined ? {} : { headers: body.headers }),
        cacheTtlSeconds: 0,
      });
      if (!result.ok) {
        return errorResponse(
          c,
          errorCodeOfProxyError(result.error),
          proxyErrorMessageKey(result.error),
          {
            proxyError: result.error,
            ...(result.status === undefined ? {} : { status: result.status }),
          },
        );
      }
      return successResponse(c, testResultOf(result.status, result.contentType, result.body));
    },
  );
};
