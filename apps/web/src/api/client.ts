// The browser's only way to talk to the API. Every request:
// - goes to the configured API base URL, with the session cookie (credentials: 'include'; public
//   view pages leave it out);
// - is answered with the contracts envelope, which is parsed here: success data is checked
//   against the expected schema, an error envelope becomes its ApiError, and anything else
//   (no answer, an HTML error page, data of the wrong shape) becomes a ClientFailure;
// - when it changes state (POST, PUT, PATCH, DELETE), carries the session's CSRF token and a new
//   Idempotency-Key (AGENTS.md invariant 7).
// Results are values, never thrown, so every failure can be shown with ErrorMessage.
import {
  CSRF_TOKEN_HEADER,
  ErrorEnvelope,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  REQUEST_ID_HEADER,
  RequestId,
  apiRequestTimeoutMillis,
  type ApiError,
} from '@livetables/contracts';
import type { ApiFailure, BadResponseFailure } from './failure.js';

/** A zod-like schema: anything with `safeParse`, such as the contracts schemas. */
export interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

/** What a request produced: the response data, or why there is none. */
export type ApiResult<T> =
  | { readonly ok: true; readonly data: T; readonly requestId: RequestId }
  | {
      readonly ok: false;
      /** HTTP status; 0 when there was no answer. */
      readonly status: number;
      readonly error: ApiFailure;
    };

export type MutationMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface MutationOptions {
  /** Sent as JSON. Absent: no body. */
  readonly body?: unknown;
  /** The key of an earlier attempt, when retrying the same change; a new one otherwise. */
  readonly idempotencyKey?: IdempotencyKey;
}

/** `fetch` as the client uses it (the browser's, or a fake in tests). */
export type FetchFunction = (url: string, init: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  /** The API base URL without a trailing slash (VITE_PUBLIC_API_URL). */
  readonly baseUrl: string;
  readonly fetch: FetchFunction;
  /** A new random Idempotency-Key; a UUID by default. */
  readonly newIdempotencyKey?: () => string;
  /** How long one request may take before it counts as unanswered. */
  readonly timeoutMillis?: number;
  /**
   * Whether requests carry the session cookie: 'include' (the default) for the signed-in app,
   * 'omit' for public view pages (P40), which never act as the visitor's session.
   */
  readonly credentials?: 'include' | 'omit';
}

export interface ApiClient {
  /** The absolute URL of an API path, for links the browser follows (single sign-on). */
  readonly url: (path: string) => string;
  /** Reads: GET `path`, expecting data that matches `schema`. */
  readonly get: <T>(path: string, schema: Schema<T>) => Promise<ApiResult<T>>;
  /** Changes: sends the CSRF token and an Idempotency-Key, expecting data that matches `schema`. */
  readonly mutate: <T>(
    method: MutationMethod,
    path: string,
    schema: Schema<T>,
    options?: MutationOptions,
  ) => Promise<ApiResult<T>>;
  /** The CSRF token of the current session (from GET /auth/session); undefined when signed out. */
  readonly setCsrfToken: (token: string | undefined) => void;
  /** Calls `listener` with every error the API answers (such as an ended session). */
  readonly onError: (listener: (error: ApiError) => void) => () => void;
}

/**
 * Sent in the CSRF header while there is no session (signing in): the API then only checks that
 * the header is present, which a page on another site cannot arrange.
 */
export const NO_SESSION_CSRF_VALUE = 'none';

/**
 * A path on the API: starts with one "/", URL-safe characters only, optionally with a query
 * string (no fragment).
 */
const API_PATH =
  /^\/(?!\/)[A-Za-z0-9\-._~!$&'()*+,;=:@%/]*(?:\?[A-Za-z0-9\-._~!$&'()*+,;=:@%/?]*)?$/;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const browserIdempotencyKey = (): string => crypto.randomUUID();

/** The success envelope's data and request ID, if `body` is exactly one and its data matches. */
const successOf = <T>(
  body: unknown,
  schema: Schema<T>,
): { readonly data: T; readonly requestId: RequestId } | undefined => {
  if (!isRecord(body) || !('data' in body)) return undefined;
  if (Object.keys(body).some((key) => key !== 'data' && key !== 'requestId')) return undefined;
  const requestId = RequestId.safeParse(body['requestId']);
  const data = schema.safeParse(body['data']);
  return requestId.success && data.success
    ? { data: data.data, requestId: requestId.data }
    : undefined;
};

export const createApiClient = ({
  baseUrl,
  fetch: fetchFunction,
  newIdempotencyKey = browserIdempotencyKey,
  timeoutMillis = apiRequestTimeoutMillis,
  credentials = 'include',
}: ApiClientOptions): ApiClient => {
  let csrfToken: string | undefined;
  const listeners = new Set<(error: ApiError) => void>();

  const url = (path: string): string => {
    if (!API_PATH.test(path)) throw new TypeError('API paths start with a single "/"');
    return `${baseUrl}${path}`;
  };

  const nextIdempotencyKey = (): IdempotencyKey => {
    const key = IdempotencyKey.safeParse(newIdempotencyKey());
    if (!key.success) throw new TypeError('the Idempotency-Key generator made an invalid key');
    return key.data;
  };

  const request = async <T>(
    method: 'GET' | MutationMethod,
    path: string,
    schema: Schema<T>,
    options: MutationOptions = {},
  ): Promise<ApiResult<T>> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (method !== 'GET') {
      headers[IDEMPOTENCY_KEY_HEADER] = options.idempotencyKey ?? nextIdempotencyKey();
      headers[CSRF_TOKEN_HEADER] = csrfToken ?? NO_SESSION_CSRF_VALUE;
    }
    const hasBody = method !== 'GET' && options.body !== undefined;
    if (hasBody) headers['Content-Type'] = 'application/json';
    const target = url(path);

    let status: number;
    let requestId: RequestId | undefined;
    let text: string;
    try {
      const response = await fetchFunction(target, {
        method,
        headers,
        body: hasBody ? JSON.stringify(options.body) : null,
        credentials,
        mode: 'cors',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMillis),
      });
      status = response.status;
      const headerId = RequestId.safeParse(response.headers.get(REQUEST_ID_HEADER));
      requestId = headerId.success ? headerId.data : undefined;
      text = await response.text();
    } catch {
      return { ok: false, status: 0, error: { kind: 'network' } };
    }

    const badResponse = (): ApiResult<T> => {
      const error: BadResponseFailure =
        requestId === undefined
          ? { kind: 'badResponse', status }
          : { kind: 'badResponse', status, requestId };
      return { ok: false, status, error };
    };

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return badResponse();
    }
    const succeeded = status >= 200 && status < 300;
    const envelope = ErrorEnvelope.safeParse(body);
    if (envelope.success) {
      if (succeeded) return badResponse();
      const { error } = envelope.data;
      for (const listener of [...listeners]) listener(error);
      return { ok: false, status, error };
    }
    const success = succeeded ? successOf(body, schema) : undefined;
    return success === undefined ? badResponse() : { ok: true, ...success };
  };

  return {
    url,
    get: (path, schema) => request('GET', path, schema),
    mutate: (method, path, schema, options) => request(method, path, schema, options),
    setCsrfToken: (token) => {
      csrfToken = token;
    },
    onError: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
