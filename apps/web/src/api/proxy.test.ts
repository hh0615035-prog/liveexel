import { SecretRef } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { createApiClient, type FetchFunction } from './client.js';
import { proxyApi } from './proxy.js';

const BASE = 'http://localhost:8787';
const RESULT = {
  status: 200,
  contentType: 'json',
  preview: '{\n  "temp": 21\n}',
  truncated: false,
  sample: { type: 'json', value: { temp: 21 } },
};

describe('proxy API', () => {
  it('posts the test request and parses the preview', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch: FetchFunction = (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(
        new Response(JSON.stringify({ data: RESULT, requestId: 'req_1' }), { status: 200 }),
      );
    };
    const client = createApiClient({ baseUrl: BASE, fetch });
    client.setCsrfToken('csrf-1');
    const request = {
      url: 'https://api.example.com/v1/weather',
      secretRef: SecretRef.parse('sec_1'),
      headers: [{ name: 'X-Api-Key', value: '{secret}' }],
    };
    expect(await proxyApi(client).test(request)).toEqual({
      ok: true,
      data: RESULT,
      requestId: 'req_1',
    });
    expect(calls[0]?.url).toBe(`${BASE}/proxy/test`);
    expect(calls[0]?.init.method).toBe('POST');
    const body = calls[0]?.init.body;
    expect(typeof body === 'string' ? (JSON.parse(body) as unknown) : body).toEqual(request);
  });
});
