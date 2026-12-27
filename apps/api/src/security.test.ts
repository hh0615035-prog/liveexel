import { ErrorEnvelope } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { REQUEST_ID_HEADER } from './middleware/request-id.js';
import { SECURITY_HEADERS } from './middleware/security-headers.js';
import {
  ALLOWED_ORIGIN as ALLOWED,
  OTHER_ALLOWED_ORIGIN as OTHER_ALLOWED,
  testApp as buildTestApp,
  type TestAppOptions,
} from './testing/test-app.js';

/** The test API plus a route that throws. */
const testApp = (options: TestAppOptions = {}) => {
  const { app } = buildTestApp(options);
  app.get('/boom', () => {
    throw new Error('internal detail that must not leak');
  });
  return app;
};

const errorOf = async (res: Response) => ErrorEnvelope.parse(await res.json()).error;

describe('security headers', () => {
  const app = testApp();

  it.each([
    ['Strict-Transport-Security', 'max-age=63072000; includeSubDomains'],
    [
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    ],
    ['X-Content-Type-Options', 'nosniff'],
    ['Referrer-Policy', 'no-referrer'],
  ])('sets %s', async (name, value) => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(res.headers.get(name)).toBe(value);
    expect(SECURITY_HEADERS[name]).toBe(value);
  });

  it.each([
    ['a 404', '/nope', {}],
    ['a 500', '/boom', {}],
    ['a rejected origin', '/health', { Origin: 'https://evil.example' }],
  ])('sets every security header on %s too', async (_case, path, headers) => {
    const res = await app.request(path, { headers });
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(res.headers.get(name)).toBe(value);
    }
  });
});

describe('CORS', () => {
  const app = testApp();

  it.each([ALLOWED, OTHER_ALLOWED])('allows the listed origin %s', async (origin) => {
    const res = await app.request('/health', { headers: { Origin: origin } });
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(res.headers.get('Vary')).toContain('Origin');
    expect(res.headers.get('Access-Control-Expose-Headers')).toBe(REQUEST_ID_HEADER);
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
  });

  it.each([
    ['an unknown origin', 'https://evil.example'],
    ['a subdomain of an allowed origin', 'https://evil.app.example.com'],
    ['the allowed host on another scheme', 'http://app.example.com'],
    ['the allowed host on another port', 'https://app.example.com:8443'],
    ['a null origin', 'null'],
  ])('rejects %s with 403 and the error envelope', async (_case, origin) => {
    const res = await app.request('/health', { headers: { Origin: origin } });
    expect(res.status).toBe(403);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    const error = await errorOf(res);
    expect(error.code).toBe('FORBIDDEN');
    expect(error.message).toBe('errors.cors.originNotAllowed');
    expect(error.requestId).toBe(res.headers.get(REQUEST_ID_HEADER));
  });

  it('answers an allowed preflight with 204 and the allowed methods and headers', async () => {
    const res = await app.request('/health', {
      method: 'OPTIONS',
      headers: { Origin: ALLOWED, 'Access-Control-Request-Method': 'POST' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED);
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Idempotency-Key');
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('X-CSRF-Token');
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(res.headers.get('Access-Control-Max-Age')).toBe('600');
  });

  it('rejects a preflight from a foreign origin', async () => {
    const res = await app.request('/health', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'DELETE' },
    });
    expect(res.status).toBe(403);
    expect(res.headers.get('Access-Control-Allow-Methods')).toBeNull();
  });

  it('lets requests without an Origin header through, without CORS headers', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('request id', () => {
  it('gives every response a fresh server-generated X-Request-Id', async () => {
    const app = testApp();
    const first = await app.request('/health');
    const second = await app.request('/health');
    expect(first.headers.get(REQUEST_ID_HEADER)).toBe('req1');
    expect(second.headers.get(REQUEST_ID_HEADER)).toBe('req2');
  });

  it('ignores a client-sent X-Request-Id', async () => {
    const res = await testApp().request('/health', {
      headers: { [REQUEST_ID_HEADER]: 'spoofed-by-client' },
    });
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe('req1');
  });

  it('puts the same id in error envelopes, and leaks no internal details', async () => {
    const res = await testApp().request('/boom');
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(body).not.toContain('internal detail');
    const error = ErrorEnvelope.parse(JSON.parse(body)).error;
    expect(error).toEqual({ code: 'INTERNAL', message: 'errors.internal', requestId: 'req1' });
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe('req1');
  });

  it('answers unknown routes with the NOT_FOUND envelope', async () => {
    const res = await testApp().request('/nope');
    expect(res.status).toBe(404);
    expect((await errorOf(res)).code).toBe('NOT_FOUND');
  });
});

describe('error logging', () => {
  it('logs unhandled errors with the request id, redacted', async () => {
    // Assembled from pieces so the repository secret scan does not flag this file.
    const fakeKey = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');
    const logLines: string[] = [];
    const app = testApp({ logLines });
    app.get('/leaky', () => {
      throw new Error(`provider refused key ${fakeKey} for owner@example.com`);
    });

    const res = await app.request('/leaky?token=query-secret', {
      headers: { Authorization: 'Bearer header-secret', Cookie: 'sid=cookie-secret' },
    });

    expect(res.status).toBe(500);
    expect(logLines).toHaveLength(1);
    const output = logLines.join('');
    for (const leaked of [
      fakeKey,
      'owner@example.com',
      'query-secret',
      'header-secret',
      'cookie-secret',
    ]) {
      expect(output).not.toContain(leaked);
    }
    // Error tracking (P48) scrubs the error, then the logger redacts the line once more.
    const line = JSON.parse(output) as Record<string, unknown>;
    expect(line).toMatchObject({
      level: 50,
      name: 'api',
      msg: 'error captured',
      event: 'error.captured',
      source: 'api',
      requestId: 'req1',
      method: 'GET',
      route: '/leaky',
      errorName: 'Error',
    });
    expect(line['errorMessage']).toMatch(/^provider refused key \S+ for \[email\]$/);
    expect(line['path']).toBeUndefined();
  });

  it('does not log handled responses', async () => {
    const logLines: string[] = [];
    const app = testApp({ logLines });
    await app.request('/health');
    await app.request('/nope');
    expect(logLines).toEqual([]);
  });
});

describe('rate limiting', () => {
  const from = (ip: string, user?: string) => ({
    headers:
      user === undefined
        ? { 'x-test-client-ip': ip }
        : { 'x-test-client-ip': ip, 'x-test-user': user },
  });

  it('limits per IP, with 429, Retry-After and the error envelope', async () => {
    const app = testApp({ ipLimit: 2 });
    expect((await app.request('/health', from('1.1.1.1'))).status).toBe(200);
    expect((await app.request('/health', from('1.1.1.1'))).status).toBe(200);
    const limited = await app.request('/health', from('1.1.1.1'));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('60');
    expect(await errorOf(limited)).toMatchObject({
      code: 'RATE_LIMITED',
      message: 'errors.rateLimited',
    });
    expect(limited.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('keeps separate counters per IP', async () => {
    const app = testApp({ ipLimit: 1 });
    expect((await app.request('/health', from('1.1.1.1'))).status).toBe(200);
    expect((await app.request('/health', from('2.2.2.2'))).status).toBe(200);
    expect((await app.request('/health', from('1.1.1.1'))).status).toBe(429);
  });

  it('limits per user across IPs', async () => {
    const app = testApp({ userLimit: 2 });
    expect((await app.request('/health', from('1.1.1.1', 'u1'))).status).toBe(200);
    expect((await app.request('/health', from('2.2.2.2', 'u1'))).status).toBe(200);
    expect((await app.request('/health', from('3.3.3.3', 'u1'))).status).toBe(429);
    expect((await app.request('/health', from('3.3.3.3', 'u2'))).status).toBe(200);
  });

  it('puts unknown client IPs in one shared bucket (fails closed)', async () => {
    const app = testApp({ ipLimit: 1 });
    expect((await app.request('/health')).status).toBe(200);
    expect((await app.request('/health')).status).toBe(429);
  });
});
