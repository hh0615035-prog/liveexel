// The server's HTTP proxy as the API exposes it: `POST /proxy/test` (apps/api/src/proxy) runs one
// GET for the httpGet block form's "Test request" button, and the proxy's error codes, which
// request_log keeps and the API reports. The proxy itself is packages/server-core/src/proxy.
import { z } from 'zod';
import { HttpHeaders } from './http-headers.js';
import { SecretRef } from './ids.js';
import { maxProxyUrlLength } from './limits.js';
import { CellValue } from './values.js';

/** Why the proxy did not get a usable response. Stored in request_log, shown as i18n keys. */
export const ProxyErrorCode = z.enum([
  /** Not an absolute URL. */
  'INVALID_URL',
  'HTTPS_REQUIRED',
  /** The URL holds a user name or password. */
  'CREDENTIALS_IN_URL',
  'PORT_NOT_ALLOWED',
  /** The host is, or resolves to, a private, loopback, link-local, multicast or metadata address. */
  'BLOCKED_ADDRESS',
  'DNS_FAILED',
  'CONNECT_TIMEOUT',
  /** The whole request took longer than proxyTotalTimeoutMillis. */
  'TIMEOUT',
  'CONNECTION_FAILED',
  'TOO_MANY_REDIRECTS',
  /** A redirect without a usable Location. */
  'BAD_REDIRECT',
  'RESPONSE_TOO_LARGE',
  /** Not JSON, plain text or CSV. */
  'UNSUPPORTED_CONTENT_TYPE',
  'RATE_LIMITED',
  /** The secretRef is not a secret of the workspace. */
  'SECRET_NOT_FOUND',
  /** The secret exists but cannot be decrypted (its key is missing). */
  'SECRET_UNAVAILABLE',
  /** Custom headers without a secret, or headers the proxy does not allow. */
  'INVALID_HEADERS',
]);
export type ProxyErrorCode = z.infer<typeof ProxyErrorCode>;

const camel = (code: string): string =>
  code.toLowerCase().replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());

/** The i18n key of a proxy error, such as "errors.proxy.blockedAddress". */
export const proxyErrorMessageKey = (code: ProxyErrorCode): string => `errors.proxy.${camel(code)}`;

/** What a response's Content-Type says it is; nothing else passes the proxy. */
export const ProxyContentType = z.enum(['json', 'text', 'csv']);
export type ProxyContentType = z.infer<typeof ProxyContentType>;

/** A URL the proxy may be asked for (it checks much more before connecting). */
export const ProxyUrl = z.string().min(1).max(maxProxyUrlLength).startsWith('https://');

/** Body of `POST /proxy/test`: one GET, as the httpGet block would make it. */
export const ProxyTestRequest = z
  .object({
    /** The block's URL template with every placeholder filled in. */
    url: ProxyUrl,
    secretRef: SecretRef.optional(),
    headers: HttpHeaders.optional(),
  })
  .strict()
  .refine((body) => (body.headers ?? []).length === 0 || body.secretRef !== undefined, {
    message: 'Custom headers need a secret',
    path: ['headers'],
  });
export type ProxyTestRequest = z.infer<typeof ProxyTestRequest>;

/** Data of `POST /proxy/test`. */
export const ProxyTestResult = z
  .object({
    /** The response's HTTP status (after redirects). */
    status: z.int().min(100).max(599),
    contentType: ProxyContentType,
    /** The response text, cut to maxProxyPreviewBytes. */
    preview: z.string(),
    /** True when the response was longer than the preview. */
    truncated: z.boolean(),
    /**
     * The response as a cell value, to save as the block's recorded sample: JSON for a JSON
     * response, text otherwise. Null when the response was cut or is not valid JSON.
     */
    sample: CellValue.nullable(),
  })
  .strict();
export type ProxyTestResult = z.infer<typeof ProxyTestResult>;
