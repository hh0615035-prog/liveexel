// Performs the httpGet requests of block runs through the server-core proxy. Identical requests
// (same URL, secret and headers, as the proxy's cache key says) share one call: a pool lives for
// one batch of jobs, so cells that ask for the same data in that batch get the same answer, and
// the proxy's shared cache serves later batches within the block's cacheTtl.
import { CellValue, type SecretRef } from '@livetables/contracts';
import type { Actor } from '@livetables/server-core';
import { proxyCacheKey, type Proxy } from '@livetables/server-core/proxy';
import type { ExternalRequest } from '@livetables/engine';

/** An httpGet request as the engine asks for it. */
export type HttpGetRequest = Extract<ExternalRequest, { kind: 'httpGet' }>;

/** Error code of a response with a status outside 200–299. */
export const UPSTREAM_STATUS = 'UPSTREAM_STATUS';
/** Error code of a response that is not the data it says it is (e.g. JSON that does not parse). */
export const INVALID_RESPONSE = 'INVALID_RESPONSE';

/** What one request gave: the value for the httpGet node, or why there is none. */
export type FetchOutcome =
  | { readonly ok: true; readonly value: CellValue }
  /** `code`: a ProxyErrorCode, UPSTREAM_STATUS or INVALID_RESPONSE. */
  | { readonly ok: false; readonly code: string };

export interface RequestPool {
  /** Runs `request` for `actor` (whose workspace owns its secret), once per identical request. */
  fetch(actor: Actor, request: HttpGetRequest): Promise<FetchOutcome>;
}

/** The value of a successful response: JSON as a json value, text and CSV as text. */
export const valueOfResponse = (
  status: number,
  contentType: 'json' | 'text' | 'csv',
  body: string,
): FetchOutcome => {
  if (status < 200 || status > 299) return { ok: false, code: UPSTREAM_STATUS };
  let candidate: unknown;
  if (contentType === 'json') {
    try {
      candidate = { type: 'json', value: JSON.parse(body) as unknown };
    } catch {
      return { ok: false, code: INVALID_RESPONSE };
    }
  } else {
    candidate = { type: 'text', value: body };
  }
  const parsed = CellValue.safeParse(candidate);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, code: INVALID_RESPONSE };
};

/** The key that makes two requests identical (the proxy cache key; null for a bad URL). */
const requestKey = (actor: Actor, request: HttpGetRequest): string | null => {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }
  const secret: { workspaceId: string; ref: SecretRef } | null =
    request.secretRef === undefined
      ? null
      : { workspaceId: actor.workspaceId, ref: request.secretRef };
  return proxyCacheKey(url, secret, request.headers ?? []);
};

export const createRequestPool = (proxy: Proxy): RequestPool => {
  const calls = new Map<string, Promise<FetchOutcome>>();

  const perform = async (actor: Actor, request: HttpGetRequest): Promise<FetchOutcome> => {
    const result = await proxy.get(actor, {
      url: request.url,
      cacheTtlSeconds: request.cacheTtlSeconds,
      ...(request.secretRef === undefined ? {} : { secretRef: request.secretRef }),
      ...(request.headers === undefined ? {} : { headers: request.headers }),
    });
    if (!result.ok) return { ok: false, code: result.error };
    return valueOfResponse(result.status, result.contentType, result.body);
  };

  return {
    fetch: (actor, request) => {
      const key = requestKey(actor, request);
      if (key === null) return Promise.resolve({ ok: false, code: 'INVALID_URL' });
      const known = calls.get(key);
      if (known !== undefined) return known;
      const call = perform(actor, request);
      calls.set(key, call);
      return call;
    },
  };
};
