import { SecretRef, UserId, WorkspaceId, type ProxyErrorCode } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../actor.js';
import type { RequestLogInput } from '../repositories/request-log.js';
import type { UseSecretResult } from '../vault/secret-access.js';
import { createMemoryProxyCache } from './cache.js';
import {
  createProxy,
  proxyContentTypeOf,
  type ProxyDeps,
  type ProxyRateLimiter,
  type ProxyRequest,
} from './proxy.js';
import { TransportError, type TransportRequest, type TransportResponse } from './transport.js';

const actor: Actor = {
  userId: UserId.parse('user-1'),
  workspaceId: WorkspaceId.parse('ws-1'),
  role: 'member',
};
const otherWorkspace: Actor = {
  userId: UserId.parse('user-2'),
  workspaceId: WorkspaceId.parse('ws-2'),
  role: 'member',
};
const REF = SecretRef.parse('secret-1');
const SECRET = 'tok-123"abc'; // secret-scan:allow fake secret under test

const json = (
  status: number,
  body: unknown,
  contentType = 'application/json',
): TransportResponse => ({
  status,
  contentType,
  body: new TextEncoder().encode(JSON.stringify(body)),
});
const redirect = (status: number, location?: string): TransportResponse => ({
  status,
  ...(location === undefined ? {} : { location }),
  body: new Uint8Array(),
});

interface Harness {
  readonly deps: ProxyDeps;
  readonly calls: TransportRequest[];
  readonly logs: RequestLogInput[];
  readonly secretUses: string[];
  clock: number;
}

const allowAll: ProxyRateLimiter = { consume: () => Promise.resolve({ allowed: true }) };

const harness = (
  options: {
    readonly dns?: Readonly<Record<string, readonly string[]>>;
    readonly respond?: (
      request: TransportRequest,
      index: number,
    ) => TransportResponse | Promise<TransportResponse>;
    readonly secret?: UseSecretResult;
    readonly userLimiter?: ProxyRateLimiter;
    readonly workspaceLimiter?: ProxyRateLimiter;
    readonly totalTimeoutMs?: number;
  } = {},
): Harness => {
  const state: Harness = {
    calls: [],
    logs: [],
    secretUses: [],
    clock: 1_000_000,
    deps: undefined as unknown as ProxyDeps,
  };
  const dns = options.dns ?? { 'api.example.com': ['93.184.215.14'] };
  (state as { deps: ProxyDeps }).deps = {
    resolve: (hostname) => {
      const found = dns[hostname];
      return found === undefined ? Promise.reject(new Error('ENOTFOUND')) : Promise.resolve(found);
    },
    transport: async (request) => {
      state.calls.push(request);
      return (options.respond ?? (() => json(200, { ok: true })))(request, state.calls.length - 1);
    },
    secrets: {
      useSecret: (who, ref) => {
        state.secretUses.push(`${who.workspaceId}/${ref}`);
        return Promise.resolve(options.secret ?? { status: 'ok', value: SECRET });
      },
    },
    requestLog: {
      logRequest: (_who, input) => {
        state.logs.push(input);
        return Promise.resolve(true);
      },
    },
    limiters: {
      user: options.userLimiter ?? allowAll,
      workspace: options.workspaceLimiter ?? allowAll,
    },
    cache: createMemoryProxyCache({ now: () => state.clock }),
    now: () => state.clock,
    ...(options.totalTimeoutMs === undefined ? {} : { totalTimeoutMs: options.totalTimeoutMs }),
  };
  return state;
};

const get = (h: Harness, request: ProxyRequest, who: Actor = actor) =>
  createProxy(h.deps).get(who, request);

const loggedUrl = (input: RequestLogInput): string => String(input.url);

describe('proxy: SSRF', () => {
  it.each([
    ['127.0.0.1'],
    ['10.1.2.3'],
    ['169.254.169.254'],
    ['100.64.1.1'],
    ['::1'],
    ['::ffff:127.0.0.1'],
    ['fd00:ec2::254'],
    ['64:ff9b::a9fe:a9fe'],
  ])('refuses a host that resolves to %s and never connects', async (address) => {
    const h = harness({ dns: { 'evil.example': [address] } });
    expect(await get(h, { url: 'https://evil.example/latest/meta-data' })).toEqual({
      ok: false,
      error: 'BLOCKED_ADDRESS',
    });
    expect(h.calls).toEqual([]);
    expect(h.logs).toMatchObject([{ errorCode: 'BLOCKED_ADDRESS' }]);
  });

  it('refuses a host with any blocked address among public ones', async () => {
    const h = harness({ dns: { 'mixed.example': ['93.184.215.14', '10.0.0.5'] } });
    expect(await get(h, { url: 'https://mixed.example/' })).toMatchObject({
      error: 'BLOCKED_ADDRESS',
    });
    expect(h.calls).toEqual([]);
  });

  it.each([
    ['https://127.0.0.1/'],
    ['https://[::1]/'],
    ['https://[::ffff:169.254.169.254]/'],
    ['https://2130706433/'],
    ['https://169.254.169.254/latest/meta-data/iam'],
  ])('refuses the IP literal in %s', async (url) => {
    const literal = new URL(url).hostname.replace(/^\[(.*)\]$/, '$1');
    const h = harness({ dns: { [literal]: [literal] } });
    expect(await get(h, { url })).toMatchObject({ ok: false, error: 'BLOCKED_ADDRESS' });
    expect(h.calls).toEqual([]);
  });

  it.each<[string, ProxyErrorCode]>([
    ['http://api.example.com/', 'HTTPS_REQUIRED'],
    ['https://u:p@api.example.com/', 'CREDENTIALS_IN_URL'], // secret-scan:allow fake credentials under test
    ['https://api.example.com:22/', 'PORT_NOT_ALLOWED'],
    ['nope', 'INVALID_URL'],
  ])('refuses %s before resolving it', async (url, error) => {
    const h = harness();
    expect(await get(h, { url })).toEqual({ ok: false, error });
    expect(h.calls).toEqual([]);
  });

  it('connects to the address it checked, with the host name for TLS and Host', async () => {
    const h = harness();
    await get(h, { url: 'https://api.example.com/v1/rates?base=EUR' });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.address).toBe('93.184.215.14');
    expect(h.calls[0]?.url.href).toBe('https://api.example.com/v1/rates?base=EUR');
  });

  it('checks every redirect again: one to a private address is refused', async () => {
    const h = harness({
      dns: { 'api.example.com': ['93.184.215.14'], 'internal.example': ['192.168.0.10'] },
      respond: (_request, index) =>
        index === 0 ? redirect(302, 'https://internal.example/admin') : json(200, {}),
    });
    expect(await get(h, { url: 'https://api.example.com/start' })).toEqual({
      ok: false,
      error: 'BLOCKED_ADDRESS',
    });
    expect(h.calls).toHaveLength(1);
  });

  it.each<[string, ProxyErrorCode]>([
    ['http://api.example.com/plain', 'HTTPS_REQUIRED'],
    ['https://api.example.com:25/', 'PORT_NOT_ALLOWED'],
    ['https://a:b@api.example.com/', 'CREDENTIALS_IN_URL'], // secret-scan:allow fake credentials under test
    ['https://[::1]/', 'BLOCKED_ADDRESS'],
  ])('refuses a redirect to %s', async (location, error) => {
    const h = harness({
      dns: { 'api.example.com': ['93.184.215.14'], '::1': ['::1'] },
      respond: (_request, index) => (index === 0 ? redirect(301, location) : json(200, {})),
    });
    expect(await get(h, { url: 'https://api.example.com/start' })).toMatchObject({
      ok: false,
      error,
    });
    expect(h.calls).toHaveLength(1);
  });

  it('follows at most three redirects', async () => {
    const follow = harness({
      respond: (_request, index) =>
        index < 3 ? redirect(307, `/hop${index + 1}`) : json(200, { done: true }),
    });
    expect(await get(follow, { url: 'https://api.example.com/hop0' })).toMatchObject({
      ok: true,
      status: 200,
    });
    expect(follow.calls.map((call) => call.url.pathname)).toEqual([
      '/hop0',
      '/hop1',
      '/hop2',
      '/hop3',
    ]);

    const loop = harness({ respond: () => redirect(302, '/again') });
    expect(await get(loop, { url: 'https://api.example.com/again' })).toEqual({
      ok: false,
      error: 'TOO_MANY_REDIRECTS',
      status: 302,
    });
    expect(loop.calls).toHaveLength(4);
  });

  it('refuses a redirect without a Location', async () => {
    const h = harness({ respond: () => redirect(302) });
    expect(await get(h, { url: 'https://api.example.com/' })).toMatchObject({
      error: 'BAD_REDIRECT',
    });
  });

  it('keeps the secret header on the same origin only', async () => {
    const h = harness({
      dns: { 'api.example.com': ['93.184.215.14'], 'cdn.example.net': ['93.184.215.15'] },
      respond: (_request, index) =>
        index === 0
          ? redirect(302, '/v2')
          : index === 1
            ? redirect(302, 'https://cdn.example.net/x')
            : json(200, {}),
    });
    await get(h, { url: 'https://api.example.com/v1', secretRef: REF });
    expect(h.calls[0]?.headers).toEqual({ Authorization: `Bearer ${SECRET}` });
    expect(h.calls[1]?.headers).toEqual({ Authorization: `Bearer ${SECRET}` });
    expect(h.calls[2]?.headers).toEqual({});
  });
});

describe('proxy: secrets and headers', () => {
  it('sends no headers of its own choosing without a secret', async () => {
    const h = harness();
    await get(h, { url: 'https://api.example.com/' });
    expect(h.calls[0]?.headers).toEqual({});
    expect(h.secretUses).toEqual([]);
  });

  it('injects the secret into custom header templates, in the actor workspace', async () => {
    const h = harness();
    await get(h, {
      url: 'https://api.example.com/',
      secretRef: REF,
      headers: [
        { name: 'X-Api-Key', value: '{secret}' },
        { name: 'X-Client', value: 'livetables' },
      ],
    });
    expect(h.calls[0]?.headers).toEqual({ 'X-Api-Key': SECRET, 'X-Client': 'livetables' });
    expect(h.secretUses).toEqual(['ws-1/secret-1']);
  });

  it('refuses custom headers without a secret, and forbidden ones', async () => {
    const h = harness();
    expect(
      await get(h, { url: 'https://api.example.com/', headers: [{ name: 'X-A', value: '1' }] }),
    ).toEqual({ ok: false, error: 'INVALID_HEADERS' });
    expect(
      await get(h, {
        url: 'https://api.example.com/',
        secretRef: REF,
        headers: [{ name: 'Cookie', value: 'session={secret}' }],
      }),
    ).toEqual({ ok: false, error: 'INVALID_HEADERS' });
    expect(h.calls).toEqual([]);
  });

  it('refuses a secret that would break the header (a line break in it)', async () => {
    const h = harness({ secret: { status: 'ok', value: 'abc\r\nX-Evil: 1' } });
    expect(await get(h, { url: 'https://api.example.com/', secretRef: REF })).toEqual({
      ok: false,
      error: 'INVALID_HEADERS',
    });
    expect(h.calls).toEqual([]);
  });

  it('reports a missing or undecryptable secret', async () => {
    const missing = harness({ secret: { status: 'not_found' } });
    expect(await get(missing, { url: 'https://api.example.com/', secretRef: REF })).toEqual({
      ok: false,
      error: 'SECRET_NOT_FOUND',
    });
    const locked = harness({ secret: { status: 'unavailable', reason: 'key_missing' } });
    expect(await get(locked, { url: 'https://api.example.com/', secretRef: REF })).toEqual({
      ok: false,
      error: 'SECRET_UNAVAILABLE',
    });
    expect(missing.calls).toEqual([]);
    expect(locked.calls).toEqual([]);
  });

  it('never echoes the secret, even when upstream reflects it', async () => {
    const h = harness({
      respond: (request) => json(200, { youSent: request.headers.Authorization, raw: SECRET }),
    });
    const result = await get(h, { url: 'https://api.example.com/echo', secretRef: REF });
    expect(result.ok).toBe(true);
    const body = result.ok ? result.body : '';
    expect(body).not.toContain('tok-123');
    expect(body).toContain('[secret]');
  });
});

describe('proxy: responses', () => {
  it.each([
    ['application/json', 'json'],
    ['application/json; charset=utf-8', 'json'],
    ['application/vnd.api+json', 'json'],
    ['text/plain', 'text'],
    ['TEXT/CSV; charset=UTF-8', 'csv'],
  ])('passes %s as %s', (header, type) => {
    expect(proxyContentTypeOf(header)).toBe(type);
  });

  it.each([
    ['text/html'],
    ['application/xml'],
    ['image/png'],
    ['application/octet-stream'],
    [undefined],
  ])('refuses %s', async (contentType) => {
    expect(proxyContentTypeOf(contentType)).toBeNull();
    const h = harness({
      respond: () => ({
        status: 200,
        ...(contentType === undefined ? {} : { contentType }),
        body: new Uint8Array([60, 104, 49, 62]),
      }),
    });
    expect(await get(h, { url: 'https://api.example.com/' })).toEqual({
      ok: false,
      error: 'UNSUPPORTED_CONTENT_TYPE',
      status: 200,
    });
  });

  it('returns an upstream error status with its body', async () => {
    const h = harness({ respond: () => json(404, { error: 'not found' }) });
    expect(await get(h, { url: 'https://api.example.com/missing' })).toEqual({
      ok: true,
      status: 404,
      contentType: 'json',
      body: '{"error":"not found"}',
      cached: 'miss',
    });
  });

  it.each<[ProxyErrorCode]>([['CONNECT_TIMEOUT'], ['RESPONSE_TOO_LARGE'], ['CONNECTION_FAILED']])(
    'reports the transport failure %s',
    async (code) => {
      const h = harness({
        respond: () => {
          throw new TransportError(code);
        },
      });
      expect(await get(h, { url: 'https://api.example.com/' })).toEqual({ ok: false, error: code });
      expect(h.logs).toMatchObject([{ errorCode: code }]);
    },
  );

  it('reports DNS failures', async () => {
    const h = harness({ dns: {} });
    expect(await get(h, { url: 'https://nowhere.example/' })).toEqual({
      ok: false,
      error: 'DNS_FAILED',
    });
  });

  it('stops the whole request at the total timeout', async () => {
    const h = harness({
      totalTimeoutMs: 20,
      respond: (request) =>
        new Promise((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(new TransportError('TIMEOUT')));
        }),
    });
    expect(await get(h, { url: 'https://api.example.com/slow' })).toEqual({
      ok: false,
      error: 'TIMEOUT',
    });
  });

  it('reads no more than maxResponseBytes', async () => {
    const h = harness();
    await get(h, { url: 'https://api.example.com/' });
    expect(h.calls[0]?.maxBytes).toBe(5 * 1024 * 1024);
  });
});

describe('proxy: request_log', () => {
  it('logs host, path, status, duration and error code, never the query or headers', async () => {
    const h = harness({
      respond: (_request, index) => (index === 0 ? redirect(302, '/b?token=2') : json(200, {})),
    });
    await get(h, {
      url: 'https://api.example.com/a?apikey=k3y#frag',
      secretRef: REF,
      headers: [{ name: 'X-Key', value: '{secret}' }],
    });
    expect(h.logs).toHaveLength(2);
    expect(h.logs[0]).toMatchObject({ method: 'GET', status: 302 });
    expect(h.logs[1]).toMatchObject({ method: 'GET', status: 200 });
    // The repository reduces the URL to host and path; it is never given headers or a body.
    for (const entry of h.logs) {
      expect(Object.keys(entry).sort()).toEqual(['durationMs', 'method', 'status', 'url']);
      expect(JSON.stringify(entry)).not.toContain(SECRET);
    }
    expect(loggedUrl(h.logs[0] as RequestLogInput)).not.toContain('#frag');
  });

  it('logs a refused URL when it has a host to log', async () => {
    const h = harness();
    await get(h, { url: 'https://api.example.com:22/x' });
    expect(h.logs).toMatchObject([{ errorCode: 'PORT_NOT_ALLOWED' }]);
  });
});

describe('proxy: rate limits', () => {
  const limiter = (allowedCalls: number): ProxyRateLimiter & { keys: string[] } => {
    const keys: string[] = [];
    return {
      keys,
      consume: (key) => {
        keys.push(key);
        return Promise.resolve({ allowed: keys.length <= allowedCalls });
      },
    };
  };

  it('limits per user and per workspace', async () => {
    const user = limiter(1);
    const h = harness({ userLimiter: user });
    expect((await get(h, { url: 'https://api.example.com/1' })).ok).toBe(true);
    expect(await get(h, { url: 'https://api.example.com/2' })).toEqual({
      ok: false,
      error: 'RATE_LIMITED',
    });
    expect(user.keys).toEqual(['user:user-1', 'user:user-1']);

    const workspace = limiter(0);
    const w = harness({ workspaceLimiter: workspace });
    expect(await get(w, { url: 'https://api.example.com/' })).toEqual({
      ok: false,
      error: 'RATE_LIMITED',
    });
    expect(workspace.keys).toEqual(['ws:ws-1']);
    expect(w.calls).toEqual([]);
  });
});

describe('proxy: cache', () => {
  it('shares a cached response for the same URL, until the TTL ends', async () => {
    const h = harness({ respond: (_r, index) => json(200, { call: index }) });
    const request = { url: 'https://API.example.com:443/rates#x', cacheTtlSeconds: 60 };
    expect(await get(h, request)).toMatchObject({ body: '{"call":0}', cached: 'miss' });
    expect(
      await get(h, { ...request, url: 'https://api.example.com/rates' }, otherWorkspace),
    ).toMatchObject({
      body: '{"call":0}',
      cached: 'hit',
    });
    h.clock += 61_000;
    expect(await get(h, request)).toMatchObject({ body: '{"call":1}', cached: 'miss' });
    expect(h.calls).toHaveLength(2);
  });

  it('does not cache with no TTL, or an error status', async () => {
    const h = harness({ respond: (_r, index) => json(index === 0 ? 500 : 200, { call: index }) });
    await get(h, { url: 'https://api.example.com/x' });
    await get(h, { url: 'https://api.example.com/x' });
    expect(h.calls).toHaveLength(2);
    await get(h, { url: 'https://api.example.com/y', cacheTtlSeconds: 60 });
    expect(h.calls).toHaveLength(3);
  });

  it('keys a request with a secret by workspace and secretRef', async () => {
    const h = harness({ respond: (_r, index) => json(200, { call: index }) });
    const request = { url: 'https://api.example.com/me', secretRef: REF, cacheTtlSeconds: 60 };
    await get(h, request);
    expect(await get(h, request)).toMatchObject({ cached: 'hit' });
    expect(await get(h, request, otherWorkspace)).toMatchObject({ cached: 'miss' });
    expect(await get(h, { ...request, secretRef: SecretRef.parse('secret-2') })).toMatchObject({
      cached: 'miss',
    });
    expect(await get(h, { url: 'https://api.example.com/me', cacheTtlSeconds: 60 })).toMatchObject({
      cached: 'miss',
    });
  });

  it('serves a stale entry when upstream fails (stale-if-error)', async () => {
    let failWith: 'network' | 'status' | null = null;
    const h = harness({
      respond: () => {
        if (failWith === 'network') throw new TransportError('CONNECTION_FAILED');
        if (failWith === 'status') return json(503, { down: true });
        return json(200, { fresh: true });
      },
    });
    const request = { url: 'https://api.example.com/rates', cacheTtlSeconds: 60 };
    await get(h, request);
    h.clock += 120_000;
    failWith = 'network';
    expect(await get(h, request)).toMatchObject({
      ok: true,
      body: '{"fresh":true}',
      cached: 'stale',
    });
    failWith = 'status';
    expect(await get(h, request)).toMatchObject({
      ok: true,
      body: '{"fresh":true}',
      cached: 'stale',
    });
    h.clock += 2 * 86_400_000;
    expect(await get(h, request)).toMatchObject({ ok: true, status: 503, cached: 'miss' });
  });

  it('does not ask for a rate-limit slot on a cache hit', async () => {
    let used = 0;
    const h = harness({
      userLimiter: {
        consume: () => {
          used += 1;
          return Promise.resolve({ allowed: true });
        },
      },
    });
    const request = { url: 'https://api.example.com/rates', cacheTtlSeconds: 60 };
    await get(h, request);
    await get(h, request);
    expect(used).toBe(1);
  });
});
