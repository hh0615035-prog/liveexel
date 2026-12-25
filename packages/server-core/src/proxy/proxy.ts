// The REST GET proxy: the only way the server (API and worker) calls an external URL for a block.
// Order of checks for one call: URL (https, no credentials, allowed port) -> headers -> cache ->
// rate limits (per user and per workspace) -> secret -> for each hop: resolve DNS here, refuse if
// any address is blocked, connect to that address, and follow at most maxProxyRedirects
// redirects, each checked again -> content type -> size. Every hop goes to request_log with host,
// path, status, duration and error code, never the query string, headers or body.
import {
  HttpHeaders,
  maxProxyRedirects,
  maxResponseBytes,
  proxyConnectTimeoutMillis,
  proxyStaleIfErrorSeconds,
  proxyTotalTimeoutMillis,
  SECRET_PLACEHOLDER,
  type HttpHeader,
  type ProxyContentType,
  type ProxyErrorCode,
  type SecretRef,
} from '@livetables/contracts';
import type { Actor } from '../actor.js';
import type { RequestLogInput } from '../repositories/request-log.js';
import type { UseSecretResult } from '../vault/secret-access.js';
import { isBlockedAddress } from './address-guard.js';
import { isFresh, type CachedResponse, type ProxyCache } from './cache.js';
import { checkProxyUrl, hostnameOf } from './url-guard.js';
import { TransportError, type Transport } from './transport.js';

/** One GET as a block makes it. */
export interface ProxyRequest {
  /** The URL with every placeholder filled in. */
  readonly url: string;
  /** The secret to inject into the headers (Authorization: Bearer {secret} when none are given). */
  readonly secretRef?: SecretRef;
  /** Header templates; `{secret}` in a value is replaced by the secret on the server. */
  readonly headers?: readonly HttpHeader[];
  /** How long a response may be reused (the block's cacheTtl); 0 or absent: not cached. */
  readonly cacheTtlSeconds?: number;
}

export type ProxyResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly contentType: ProxyContentType;
      /** The response text. The secret never appears in it. */
      readonly body: string;
      /** miss: fetched now; hit: fresh from the cache; stale: from the cache after a failure. */
      readonly cached: 'miss' | 'hit' | 'stale';
    }
  | { readonly ok: false; readonly error: ProxyErrorCode; readonly status?: number };

export interface Proxy {
  /** Runs one GET for the actor (whose workspace owns the secret and the rate limit). */
  get(actor: Actor, request: ProxyRequest): Promise<ProxyResult>;
}

/** Compatible with the API's RateLimiter. */
export interface ProxyRateLimiter {
  consume(key: string): Promise<{ readonly allowed: boolean }>;
}

/** Resolves a host name to all its addresses. Rejects when it cannot. */
export type Resolver = (hostname: string) => Promise<readonly string[]>;

export interface ProxyDeps {
  readonly resolve: Resolver;
  readonly transport: Transport;
  readonly secrets: { useSecret(actor: Actor, ref: SecretRef): Promise<UseSecretResult> };
  readonly requestLog: { logRequest(actor: Actor, input: RequestLogInput): Promise<boolean> };
  readonly limiters: { readonly user: ProxyRateLimiter; readonly workspace: ProxyRateLimiter };
  readonly cache: ProxyCache;
  readonly now?: () => number;
  /** Overrides for tests; the defaults come from limits.ts. */
  readonly connectTimeoutMs?: number;
  readonly totalTimeoutMs?: number;
}

/** A failure worth answering from a stale cache entry. */
const STALE_IF_ERROR: ReadonlySet<ProxyErrorCode> = new Set<ProxyErrorCode>([
  'DNS_FAILED',
  'CONNECT_TIMEOUT',
  'TIMEOUT',
  'CONNECTION_FAILED',
  'RATE_LIMITED',
]);

const PRINTABLE_HEADER_VALUE = /^[\t\x20-\x7E]*$/;
const DEFAULT_SECRET_HEADERS: readonly HttpHeader[] = [
  { name: 'Authorization', value: `Bearer ${SECRET_PLACEHOLDER}` },
];

/** What the Content-Type header says the body is, or null when the proxy does not pass it. */
export const proxyContentTypeOf = (header: string | undefined): ProxyContentType | null => {
  const mediaType = (header ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (mediaType === 'application/json' || /^application\/[a-z0-9.+-]+\+json$/.test(mediaType)) {
    return 'json';
  }
  if (mediaType === 'text/plain') return 'text';
  if (mediaType === 'text/csv') return 'csv';
  return null;
};

const charsetOf = (header: string | undefined): string => {
  const match = /;\s*charset\s*=\s*"?([A-Za-z0-9._-]+)"?/i.exec(header ?? '');
  return match?.[1] ?? 'utf-8';
};

const decode = (body: Uint8Array, contentType: string | undefined): string => {
  try {
    return new TextDecoder(charsetOf(contentType)).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
};

/** Removes every occurrence of the secret (as is and as escaped inside a JSON string). */
const scrubSecret = (text: string, secret: string): string => {
  if (secret === '') return text;
  const forms = new Set([secret, JSON.stringify(secret).slice(1, -1)]);
  let result = text;
  for (const form of forms) result = result.split(form).join('[secret]');
  return result;
};

/**
 * The cache key: method, the normalized URL (no fragment; host lower-cased, default port dropped
 * by the URL parser), and for a request with a secret the workspace, the secretRef and the header
 * templates. A request without a secret has no headers, so it is shared across workspaces.
 */
export const proxyCacheKey = (
  url: URL,
  secret: { readonly workspaceId: string; readonly ref: SecretRef } | null,
  headers: readonly HttpHeader[],
): string =>
  JSON.stringify([
    'GET',
    url.href,
    secret === null ? null : [secret.workspaceId, secret.ref],
    headers.map((header) => [header.name.toLowerCase(), header.value]),
  ]);

const withDeadline = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(new TransportError('TIMEOUT'));
      return;
    }
    const onAbort = (): void => reject(new TransportError('TIMEOUT'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error('Resolver failed'));
      },
    );
  });

type Fetched =
  | {
      readonly ok: true;
      readonly status: number;
      readonly contentType?: string;
      readonly body: Uint8Array;
    }
  | { readonly ok: false; readonly error: ProxyErrorCode; readonly status?: number };

export const createProxy = (deps: ProxyDeps): Proxy => {
  const now = deps.now ?? Date.now;
  const connectTimeoutMs = deps.connectTimeoutMs ?? proxyConnectTimeoutMillis;
  const totalTimeoutMs = deps.totalTimeoutMs ?? proxyTotalTimeoutMillis;

  const log = async (
    actor: Actor,
    url: URL,
    startedAtMs: number,
    outcome: { readonly status?: number; readonly errorCode?: ProxyErrorCode },
  ): Promise<void> => {
    await deps.requestLog.logRequest(actor, {
      method: 'GET',
      url,
      durationMs: Math.max(0, now() - startedAtMs),
      ...outcome,
    });
  };

  /** Follows the request through its redirects, checking every hop. */
  const fetchChecked = async (
    actor: Actor,
    first: URL,
    headers: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<Fetched> => {
    let url = first;
    let hopHeaders = headers;
    for (let redirects = 0; ; redirects += 1) {
      const startedAtMs = now();
      const fail = async (error: ProxyErrorCode, status?: number): Promise<Fetched> => {
        await log(actor, url, startedAtMs, {
          errorCode: error,
          ...(status === undefined ? {} : { status }),
        });
        return { ok: false, error, ...(status === undefined ? {} : { status }) };
      };

      const hostname = hostnameOf(url);
      let addresses: readonly string[];
      try {
        addresses = await withDeadline(deps.resolve(hostname), signal);
      } catch (error) {
        return fail(error instanceof TransportError ? error.code : 'DNS_FAILED');
      }
      // Every address must pass: a host that resolves to one public and one private address
      // could otherwise be reached on the private one later.
      const [address] = addresses;
      if (address === undefined) return fail('DNS_FAILED');
      if (addresses.some(isBlockedAddress)) return fail('BLOCKED_ADDRESS');

      let response;
      try {
        response = await deps.transport({
          url,
          address,
          headers: hopHeaders,
          connectTimeoutMs,
          signal,
          maxBytes: maxResponseBytes,
        });
      } catch (error) {
        return fail(error instanceof TransportError ? error.code : 'CONNECTION_FAILED');
      }

      const isRedirect = response.status >= 300 && response.status < 400 && response.status !== 304;
      if (!isRedirect) {
        await log(actor, url, startedAtMs, { status: response.status });
        return {
          ok: true,
          status: response.status,
          ...(response.contentType === undefined ? {} : { contentType: response.contentType }),
          body: response.body,
        };
      }
      if (response.location === undefined) return fail('BAD_REDIRECT', response.status);
      if (redirects >= maxProxyRedirects) return fail('TOO_MANY_REDIRECTS', response.status);
      const next = checkProxyUrl(response.location, url);
      if (!next.ok) {
        const error = next.error === 'INVALID_URL' ? 'BAD_REDIRECT' : next.error;
        await log(actor, url, startedAtMs, { status: response.status });
        if (next.url !== undefined) await log(actor, next.url, now(), { errorCode: error });
        return { ok: false, error, status: response.status };
      }
      await log(actor, url, startedAtMs, { status: response.status });
      // The secret goes only to the origin it was meant for.
      if (next.url.origin !== url.origin) hopHeaders = {};
      url = next.url;
    }
  };

  /** Takes one request from the user's and the workspace's budget; false when either is spent. */
  const withinLimits = async (actor: Actor): Promise<boolean> =>
    (await deps.limiters.user.consume(`user:${actor.userId}`)).allowed &&
    (await deps.limiters.workspace.consume(`ws:${actor.workspaceId}`)).allowed;

  return {
    async get(actor, request) {
      const checked = checkProxyUrl(request.url);
      if (!checked.ok) {
        // A refused attempt is logged too, within the same budget, so it cannot flood the log.
        if (checked.url !== undefined && (await withinLimits(actor))) {
          await log(actor, checked.url, now(), { errorCode: checked.error });
        }
        return { ok: false, error: checked.error };
      }
      const url = checked.url;

      const templates = request.headers ?? [];
      if (templates.length > 0 && request.secretRef === undefined) {
        return { ok: false, error: 'INVALID_HEADERS' };
      }
      if (!HttpHeaders.safeParse(templates).success) return { ok: false, error: 'INVALID_HEADERS' };
      const headerTemplates =
        request.secretRef !== undefined && templates.length === 0
          ? DEFAULT_SECRET_HEADERS
          : templates;

      const ttlSeconds = Math.max(0, request.cacheTtlSeconds ?? 0);
      const key = proxyCacheKey(
        url,
        request.secretRef === undefined
          ? null
          : { workspaceId: actor.workspaceId, ref: request.secretRef },
        headerTemplates,
      );
      const cachedEntry = ttlSeconds > 0 ? deps.cache.get(key) : undefined;
      const fromCache = (entry: CachedResponse, cached: 'hit' | 'stale'): ProxyResult => ({
        ok: true,
        status: entry.status,
        contentType: entry.contentType,
        body: entry.body,
        cached,
      });
      if (cachedEntry !== undefined && isFresh(cachedEntry, now()))
        return fromCache(cachedEntry, 'hit');
      const failOrStale = (error: ProxyErrorCode, status?: number): ProxyResult => {
        const serveStale =
          cachedEntry !== undefined &&
          (STALE_IF_ERROR.has(error) || (status !== undefined && status >= 500));
        if (serveStale) return fromCache(cachedEntry, 'stale');
        return { ok: false, error, ...(status === undefined ? {} : { status }) };
      };

      if (!(await withinLimits(actor))) return failOrStale('RATE_LIMITED');

      let secret = '';
      if (request.secretRef !== undefined) {
        const used = await deps.secrets.useSecret(actor, request.secretRef);
        if (used.status === 'not_found') return { ok: false, error: 'SECRET_NOT_FOUND' };
        if (used.status === 'unavailable') return { ok: false, error: 'SECRET_UNAVAILABLE' };
        secret = used.value;
      }
      const headers: Record<string, string> = {};
      for (const header of headerTemplates) {
        const value = header.value.split(SECRET_PLACEHOLDER).join(secret);
        // A secret with a line break would let a header smuggle another one in.
        if (!PRINTABLE_HEADER_VALUE.test(value)) return { ok: false, error: 'INVALID_HEADERS' };
        headers[header.name] = value;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), totalTimeoutMs);
      let fetched: Fetched;
      try {
        fetched = await fetchChecked(actor, url, headers, controller.signal);
      } finally {
        clearTimeout(timer);
      }
      if (!fetched.ok) return failOrStale(fetched.error, fetched.status);

      const contentType = proxyContentTypeOf(fetched.contentType);
      if (contentType === null) return failOrStale('UNSUPPORTED_CONTENT_TYPE', fetched.status);
      if (fetched.status >= 500 && cachedEntry !== undefined)
        return fromCache(cachedEntry, 'stale');
      const body = scrubSecret(decode(fetched.body, fetched.contentType), secret);
      if (ttlSeconds > 0 && fetched.status >= 200 && fetched.status < 300) {
        deps.cache.set(key, {
          status: fetched.status,
          contentType,
          body,
          storedAtMs: now(),
          freshMs: ttlSeconds * 1000,
          staleMs: proxyStaleIfErrorSeconds * 1000,
        });
      }
      return { ok: true, status: fetched.status, contentType, body, cached: 'miss' };
    },
  };
};
