// Custom request headers of an httpGet block. They are sent by the server's proxy only, and only
// when the block has a secret (a secretRef): the usual reason for a header is an API key, which
// the proxy puts in where a value says {secret}. The proxy owns every header that routes,
// frames or identifies the request (Host, Cookie, Content-Length, ...): blocks cannot set them.
import { z } from 'zod';
import { maxProxyHeaderValueLength, maxProxyHeaders } from './limits.js';

/** Where a header value gets the secret's value, on the server, just before sending. */
export const SECRET_PLACEHOLDER = '{secret}';

/** Header names a block may never set, lowercase. */
export const FORBIDDEN_HEADER_NAMES: readonly string[] = [
  'host',
  'cookie',
  'cookie2',
  'set-cookie',
  'connection',
  'keep-alive',
  'content-length',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'expect',
  'accept-encoding',
  'via',
  'forwarded',
];

/** Header name prefixes a block may never use, lowercase. */
export const FORBIDDEN_HEADER_PREFIXES: readonly string[] = ['proxy-', 'sec-', 'x-forwarded-'];

/** Whether a block may set a header with this name. */
export const isAllowedHeaderName = (name: string): boolean => {
  const lower = name.toLowerCase();
  return (
    !FORBIDDEN_HEADER_NAMES.includes(lower) &&
    !FORBIDDEN_HEADER_PREFIXES.some((prefix) => lower.startsWith(prefix))
  );
};

/** A header name: an HTTP token (RFC 9110), at most 64 characters, not one the proxy owns. */
export const HttpHeaderName = z
  .string()
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/)
  .refine(isAllowedHeaderName, { message: 'This header is set by the proxy' });

/** A header value: visible ASCII, spaces and tabs only (no line breaks). */
export const HttpHeaderValue = z
  .string()
  .max(maxProxyHeaderValueLength)
  .regex(/^[\t\x20-\x7E]*$/);

export const HttpHeader = z.object({ name: HttpHeaderName, value: HttpHeaderValue }).strict();
export type HttpHeader = z.infer<typeof HttpHeader>;

/** The custom headers of one request: each name once (ignoring case). */
export const HttpHeaders = z
  .array(HttpHeader)
  .max(maxProxyHeaders)
  .refine((headers) => new Set(headers.map((h) => h.name.toLowerCase())).size === headers.length, {
    message: 'Each header name may appear once',
  });
export type HttpHeaders = z.infer<typeof HttpHeaders>;
