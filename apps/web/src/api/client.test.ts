import {
  CSRF_TOKEN_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  REQUEST_ID_HEADER,
  SessionInfo,
  type ApiError,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { describeError } from '../errors/describe-error.js';
import { NO_SESSION_CSRF_VALUE, createApiClient, type FetchFunction } from './client.js';

const BASE = 'https://api.example.com';

const session = {
  user: { id: 'u1', email: 'ada@example.com', displayName: 'Ada' },
  workspace: { id: 'w1', name: 'Ada' },
  role: 'admin',
  csrfToken: 'csrf-1',
};

/** A JSON response, with the request ID header when given. */
const json = (status: number, body: unknown, requestId?: string) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...(requestId === undefined ? {} : { [REQUEST_ID_HEADER]: requestId }),
    },
  });

const unauthenticated: ApiError = {
  code: 'UNAUTHENTICATED',
  message: 'errors.auth.required',
  requestId: 'req_401' as ApiError['requestId'],
};

interface Call {
  readonly url: string;
  readonly init: RequestInit;
  readonly headers: Readonly<Record<string, string>>;
}

/** A fetch that answers with `answers` in order (an Error rejects) and records each call. */
const fakeFetch = (...answers: (Response | Error)[]) => {
  const calls: Call[] = [];
  const fetch: FetchFunction = (url, init) => {
    calls.push({ url, init, headers: init.headers as Record<string, string> });
    const answer = answers.shift();
    if (answer === undefined) return Promise.reject(new Error('no answer left'));
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { fetch, calls };
};

/** Keys k-0001-…, k-0002-…: long enough for the Idempotency-Key rules. */
const keys = () => {
  let n = 0;
  return () => {
    n += 1;
    return `key-${String(n).padStart(4, '0')}-abcdefghijkl`;
  };
};

const client = (fetch: FetchFunction, extra: { timeoutMillis?: number } = {}) =>
  createApiClient({ baseUrl: BASE, fetch, newIdempotencyKey: keys(), ...extra });

describe('API client: reads', () => {
  it('sends a GET with the session cookie and no change headers, and returns the data', async () => {
    const { fetch, calls } = fakeFetch(json(200, { data: session, requestId: 'req_1' }, 'req_1'));
    const result = await client(fetch).get('/auth/session', SessionInfo);
    expect(result).toEqual({ ok: true, data: session, requestId: 'req_1' });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(`${BASE}/auth/session`);
    expect(call?.init).toMatchObject({
      method: 'GET',
      body: null,
      credentials: 'include',
      mode: 'cors',
      cache: 'no-store',
      redirect: 'error',
    });
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    expect(call?.headers).toEqual({ Accept: 'application/json' });
  });

  it('keeps a path prefix of the base URL', async () => {
    const { fetch, calls } = fakeFetch(json(200, { data: session, requestId: 'req_1' }));
    await createApiClient({ baseUrl: `${BASE}/v1`, fetch }).get('/auth/session', SessionInfo);
    expect(calls[0]?.url).toBe(`${BASE}/v1/auth/session`);
  });
});

describe('API client: the envelope', () => {
  it('returns the error of an error envelope with its status', async () => {
    const { fetch } = fakeFetch(json(401, { error: unauthenticated }, 'req_401'));
    expect(await client(fetch).get('/auth/session', SessionInfo)).toEqual({
      ok: false,
      status: 401,
      error: unauthenticated,
    });
  });

  it.each([
    ['data of the wrong shape', 200, { data: { ...session, role: 'owner' }, requestId: 'req_1' }],
    ['extra envelope fields', 200, { data: session, requestId: 'req_1', debug: 'x' }],
    ['no data', 200, { requestId: 'req_1' }],
    ['no request ID in the body', 200, { data: session }],
    ['an invalid request ID in the body', 200, { data: session, requestId: 'a b' }],
    ['an error envelope with a success status', 200, { error: unauthenticated }],
    ['a success envelope with an error status', 500, { data: session, requestId: 'req_1' }],
    ['an error with a raw-text message', 500, { error: { ...unauthenticated, message: 'Boom' } }],
    ['a JSON array', 200, [session]],
    ['JSON null', 200, null],
  ])('reports %s as a bad response with the request ID header', async (_name, status, body) => {
    const { fetch } = fakeFetch(json(status, body, 'req_hdr'));
    expect(await client(fetch).get('/auth/session', SessionInfo)).toEqual({
      ok: false,
      status,
      error: { kind: 'badResponse', status, requestId: 'req_hdr' },
    });
  });

  it('reports an HTML error page as a bad response, without its text', async () => {
    const page = '<html><body>502 Bad Gateway nginx</body></html>';
    const { fetch } = fakeFetch(new Response(page, { status: 502 }));
    const result = await client(fetch).get('/auth/session', SessionInfo);
    expect(result).toEqual({ ok: false, status: 502, error: { kind: 'badResponse', status: 502 } });
    expect(JSON.stringify(result)).not.toContain('nginx');
  });

  it('drops a request ID header that is not a valid request ID', async () => {
    const { fetch } = fakeFetch(json(502, 'oops', '<script>'));
    expect(await client(fetch).get('/auth/session', SessionInfo)).toEqual({
      ok: false,
      status: 502,
      error: { kind: 'badResponse', status: 502 },
    });
  });

  it('reports a request without an answer as a network failure', async () => {
    const { fetch } = fakeFetch(new TypeError('Failed to fetch'));
    expect(await client(fetch).get('/auth/session', SessionInfo)).toEqual({
      ok: false,
      status: 0,
      error: { kind: 'network' },
    });
  });

  it('reports a body that cannot be read as a network failure', async () => {
    const broken = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error('connection reset'));
        },
      }),
      { status: 200 },
    );
    const { fetch } = fakeFetch(broken);
    expect(await client(fetch).get('/auth/session', SessionInfo)).toMatchObject({
      ok: false,
      error: { kind: 'network' },
    });
  });

  it('gives up on a request after the timeout', async () => {
    const hanging: FetchFunction = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new DOMException('timed out', 'TimeoutError'));
        });
      });
    expect(await client(hanging, { timeoutMillis: 5 }).get('/x', SessionInfo)).toEqual({
      ok: false,
      status: 0,
      error: { kind: 'network' },
    });
  });

  it('gives every failure a description ErrorMessage can show', async () => {
    const { fetch } = fakeFetch(
      json(401, { error: unauthenticated }),
      new Response('<html>', { status: 502, headers: { [REQUEST_ID_HEADER]: 'req_2' } }),
      new TypeError('Failed to fetch'),
    );
    const api = client(fetch);
    const codes = [];
    for (let i = 0; i < 3; i += 1) {
      const result = await api.get('/auth/session', SessionInfo);
      if (result.ok) throw new Error('expected a failure');
      codes.push(describeError(result.error));
    }
    expect(codes.map((described) => described.code)).toEqual([
      'UNAUTHENTICATED',
      'BAD_RESPONSE',
      'NETWORK',
    ]);
    expect(codes[0]?.message).toBe('errors.auth.required');
    expect(codes[1]?.requestId).toBe('req_2');
  });
});

describe('API client: changes', () => {
  it('sends an Idempotency-Key, the CSRF header and a JSON body', async () => {
    const { fetch, calls } = fakeFetch(json(200, { data: session, requestId: 'req_1' }));
    const body = { email: 'ada@example.com' };
    const result = await client(fetch).mutate('POST', '/auth/dev-login', SessionInfo, { body });
    expect(result.ok).toBe(true);
    const [call] = calls;
    expect(call?.init.method).toBe('POST');
    expect(call?.init.body).toBe(JSON.stringify(body));
    expect(call?.headers).toEqual({
      Accept: 'application/json',
      'Content-Type': 'application/json',
      [IDEMPOTENCY_KEY_HEADER]: 'key-0001-abcdefghijkl',
      [CSRF_TOKEN_HEADER]: NO_SESSION_CSRF_VALUE,
    });
  });

  it('sends no body and no content type when there is no body', async () => {
    const { fetch, calls } = fakeFetch(json(200, { data: session, requestId: 'req_1' }));
    await client(fetch).mutate('POST', '/auth/logout', SessionInfo);
    expect(calls[0]?.init.body).toBeNull();
    expect(calls[0]?.headers).not.toHaveProperty('Content-Type');
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
    'gives every %s a new Idempotency-Key',
    async (method) => {
      const ok = () => json(200, { data: session, requestId: 'req_1' });
      const { fetch, calls } = fakeFetch(ok(), ok());
      const api = client(fetch);
      await api.mutate(method, '/x', SessionInfo);
      await api.mutate(method, '/x', SessionInfo);
      const sent = calls.map((call) => call.headers[IDEMPOTENCY_KEY_HEADER]);
      expect(sent).toEqual(['key-0001-abcdefghijkl', 'key-0002-abcdefghijkl']);
      expect(calls.every((call) => call.headers[CSRF_TOKEN_HEADER] !== undefined)).toBe(true);
    },
  );

  it('reuses the key of an earlier attempt when asked to', async () => {
    const { fetch, calls } = fakeFetch(json(200, { data: session, requestId: 'req_1' }));
    const idempotencyKey = IdempotencyKey.parse('retry-key-0123456789');
    await client(fetch).mutate('PUT', '/x', SessionInfo, { idempotencyKey });
    expect(calls[0]?.headers[IDEMPOTENCY_KEY_HEADER]).toBe('retry-key-0123456789');
  });

  it('makes UUID keys by default', async () => {
    const { fetch, calls } = fakeFetch(json(200, { data: session, requestId: 'req_1' }));
    await createApiClient({ baseUrl: BASE, fetch }).mutate('POST', '/x', SessionInfo);
    const key = calls[0]?.headers[IDEMPOTENCY_KEY_HEADER];
    expect(IdempotencyKey.safeParse(key).success).toBe(true);
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it('refuses to send a change with an invalid generated key', async () => {
    const { fetch, calls } = fakeFetch(json(200, { data: session, requestId: 'req_1' }));
    const api = createApiClient({ baseUrl: BASE, fetch, newIdempotencyKey: () => 'short' });
    await expect(api.mutate('POST', '/x', SessionInfo)).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });

  it('sends the session CSRF token once known, and stops when signed out', async () => {
    const ok = () => json(200, { data: session, requestId: 'req_1' });
    const { fetch, calls } = fakeFetch(ok(), ok(), ok());
    const api = client(fetch);
    api.setCsrfToken('csrf-1');
    await api.mutate('POST', '/x', SessionInfo);
    await api.get('/auth/session', SessionInfo);
    api.setCsrfToken(undefined);
    await api.mutate('POST', '/x', SessionInfo);
    expect(calls.map((call) => call.headers[CSRF_TOKEN_HEADER])).toEqual([
      'csrf-1',
      undefined,
      NO_SESSION_CSRF_VALUE,
    ]);
  });
});

describe('API client: paths and error listeners', () => {
  it('builds absolute URLs for API paths only', () => {
    const api = client(fakeFetch().fetch);
    expect(api.url('/auth/login')).toBe(`${BASE}/auth/login`);
    expect(api.url('/workbooks/wb_1/values?since=3')).toBe(`${BASE}/workbooks/wb_1/values?since=3`);
    for (const path of [
      '//evil.example.com/x',
      'https://evil.example.com',
      'auth',
      '/a b',
      '',
      '?since=1',
      '/a?b c',
      '/a#fragment',
    ]) {
      expect(() => api.url(path)).toThrow(TypeError);
    }
  });

  it('never sends a request to another host', async () => {
    const { fetch, calls } = fakeFetch();
    await expect(client(fetch).get('//evil.example.com/x', SessionInfo)).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });

  it('tells listeners about API errors only, until they stop listening', async () => {
    const { fetch } = fakeFetch(
      json(401, { error: unauthenticated }),
      new TypeError('Failed to fetch'),
      json(200, 'not an envelope'),
      json(401, { error: unauthenticated }),
    );
    const api = client(fetch);
    const heard: ApiError[] = [];
    const stop = api.onError((error) => heard.push(error));
    for (let i = 0; i < 3; i += 1) await api.get('/auth/session', SessionInfo);
    stop();
    await api.get('/auth/session', SessionInfo);
    expect(heard).toEqual([unauthenticated]);
  });
});
