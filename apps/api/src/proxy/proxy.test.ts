import {
  ProxyTestResult,
  SecretRef,
  maxProxyPreviewBytes,
  successEnvelope,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { devUserId } from '../auth/identity.js';
import { jsonResponse } from '../testing/fake-proxy.js';
import { devSignIn, errorOf } from '../testing/session-client.js';
import { testApp } from '../testing/test-app.js';
import { cutToBytes, maxProxyTestBodyBytes, testResultOf } from './routes.js';

const Result = successEnvelope(ProxyTestResult);
/** A value that must never come back from the API. */
const VALUE = 'sk-live-PROXY-0123456789abcdef'; // secret-scan:allow made-up test value
const REF = SecretRef.parse('sec_weather');

/** Alice (admin) with Mia (member) and Vic (viewer) in her workspace; Bob has his own. */
const team = async () => {
  const ctx = testApp();
  const alice = await devSignIn(ctx.app, 'alice@example.com', 'Alice');
  const ws = alice.info.workspace.id;
  ctx.memory.addMember(ws, devUserId('mia@example.com'), 'member');
  ctx.memory.addMember(ws, devUserId('vic@example.com'), 'viewer');
  const mia = await devSignIn(ctx.app, 'mia@example.com', 'Mia');
  const vic = await devSignIn(ctx.app, 'vic@example.com', 'Vic');
  const bob = await devSignIn(ctx.app, 'bob@example.com', 'Bob');
  ctx.upstream.secrets.set(`${ws}/${REF}`, VALUE);
  return { ...ctx, alice, mia, vic, bob };
};

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

describe('POST /proxy/test', () => {
  it('returns the status and a preview of the JSON, with the value to save as sample', async () => {
    const ctx = await team();
    ctx.upstream.respond = () => jsonResponse(200, { temp: 21.5, city: 'Oslo' });
    const res = await ctx.mia.request(
      '/proxy/test',
      post({ url: 'https://api.example.com/v1/weather?city=Oslo' }),
    );
    expect(res.status).toBe(200);
    expect(Result.parse(await res.json()).data).toEqual({
      status: 200,
      contentType: 'json',
      preview: JSON.stringify({ temp: 21.5, city: 'Oslo' }, null, 2),
      truncated: false,
      sample: { type: 'json', value: { temp: 21.5, city: 'Oslo' } },
    });
    expect(ctx.upstream.requests[0]?.url.href).toBe('https://api.example.com/v1/weather?city=Oslo');
  });

  it('injects the secret on the server and never echoes it back', async () => {
    const ctx = await team();
    ctx.upstream.respond = (request) =>
      jsonResponse(200, { echoed: request.headers['X-Api-Key'], again: VALUE });
    const res = await ctx.alice.request(
      '/proxy/test',
      post({
        url: 'https://api.example.com/v1/me',
        secretRef: REF,
        headers: [{ name: 'X-Api-Key', value: '{secret}' }],
      }),
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(VALUE);
    expect(text).toContain('[secret]');
    expect(ctx.upstream.requests[0]?.headers).toEqual({ 'X-Api-Key': VALUE });
  });

  it("refuses another workspace's secret", async () => {
    const ctx = await team();
    const res = await ctx.bob.request(
      '/proxy/test',
      post({ url: 'https://api.example.com/v1/me', secretRef: REF }),
    );
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toMatchObject({
      code: 'NOT_FOUND',
      message: 'errors.proxy.secretNotFound',
      details: { proxyError: 'SECRET_NOT_FOUND' },
    });
    expect(ctx.upstream.requests).toEqual([]);
  });

  it('is for admins and members, not viewers', async () => {
    const ctx = await team();
    const res = await ctx.vic.request('/proxy/test', post({ url: 'https://api.example.com/' }));
    expect(res.status).toBe(403);
    expect(ctx.upstream.requests).toEqual([]);
  });

  it.each([
    [{ url: 'http://api.example.com/' }],
    [{ url: 'https://api.example.com/', headers: [{ name: 'X-A', value: '1' }] }],
    [{ url: 'https://api.example.com/', extra: true }],
    ['not an object'],
  ])('refuses the malformed request %j', async (body) => {
    const ctx = await team();
    const res = await ctx.mia.request('/proxy/test', post(body));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({
      code: 'VALIDATION',
      message: 'errors.proxy.invalid',
    });
  });

  it('refuses a body over the limit', async () => {
    const ctx = await team();
    const res = await ctx.mia.request(
      '/proxy/test',
      post({ url: `https://api.example.com/${'a'.repeat(maxProxyTestBodyBytes)}` }),
    );
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ details: { maxBytes: maxProxyTestBodyBytes } });
  });

  it.each([
    [
      'https://metadata.example.com/latest/meta-data',
      400,
      'VALIDATION',
      'errors.proxy.blockedAddress',
    ],
    ['https://api.example.com:22/', 400, 'VALIDATION', 'errors.proxy.portNotAllowed'],
    ['https://unknown.example.com/', 502, 'UPSTREAM_FAILED', 'errors.proxy.dnsFailed'],
  ])('reports %s as %i %s', async (url, status, code, message) => {
    const ctx = await team();
    const res = await ctx.mia.request('/proxy/test', post({ url }));
    expect(res.status).toBe(status);
    expect(await errorOf(res)).toMatchObject({ code, message });
    expect(ctx.upstream.requests).toEqual([]);
  });

  it('reports an unsupported response with its upstream status', async () => {
    const ctx = await team();
    ctx.upstream.respond = () => ({
      status: 200,
      contentType: 'text/html',
      body: new TextEncoder().encode('<h1>hi</h1>'),
    });
    const res = await ctx.mia.request('/proxy/test', post({ url: 'https://api.example.com/' }));
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toMatchObject({
      message: 'errors.proxy.unsupportedContentType',
      details: { proxyError: 'UNSUPPORTED_CONTENT_TYPE', status: 200 },
    });
  });

  it('does not cache test requests', async () => {
    const ctx = await team();
    await ctx.mia.request('/proxy/test', post({ url: 'https://api.example.com/x' }));
    await ctx.mia.request('/proxy/test', post({ url: 'https://api.example.com/x' }));
    expect(ctx.upstream.requests).toHaveLength(2);
  });
});

describe('testResultOf', () => {
  it('offers no sample for an error status or a JSON body that does not parse', () => {
    expect(testResultOf(404, 'json', '{"error":"missing"}')).toMatchObject({
      status: 404,
      sample: null,
    });
    expect(testResultOf(200, 'json', '{oops')).toMatchObject({ preview: '{oops', sample: null });
  });

  it('keeps text and CSV as text', () => {
    expect(testResultOf(200, 'csv', 'a,b\n1,2')).toEqual({
      status: 200,
      contentType: 'csv',
      preview: 'a,b\n1,2',
      truncated: false,
      sample: { type: 'text', value: 'a,b\n1,2' },
    });
  });

  it('cuts a long response to the preview size and offers no sample then', () => {
    const big = JSON.stringify({ rows: 'x'.repeat(maxProxyPreviewBytes * 2) });
    const result = testResultOf(200, 'json', big);
    expect(result.truncated).toBe(true);
    expect(result.sample).toBeNull();
    expect(Buffer.byteLength(result.preview)).toBeLessThanOrEqual(maxProxyPreviewBytes);
  });

  it('never cuts a character in half', () => {
    expect(cutToBytes('aé€', 1)).toBe('a');
    expect(cutToBytes('aé€', 2)).toBe('a');
    expect(cutToBytes('aé€', 3)).toBe('aé');
    expect(cutToBytes('aé€', 5)).toBe('aé');
    expect(cutToBytes('aé€', 6)).toBe('aé€');
  });
});
