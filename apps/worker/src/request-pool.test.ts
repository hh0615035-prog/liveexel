import { NodeId, SecretRef, UserId, WorkspaceId } from '@livetables/contracts';
import type { Actor } from '@livetables/server-core';
import type { Proxy, ProxyRequest, ProxyResult } from '@livetables/server-core/proxy';
import { describe, expect, it } from 'vitest';
import {
  INVALID_RESPONSE,
  UPSTREAM_STATUS,
  createRequestPool,
  valueOfResponse,
  type HttpGetRequest,
} from './request-pool.js';

const actor = (workspace: string): Actor => ({
  userId: UserId.parse('admin'),
  workspaceId: WorkspaceId.parse(workspace),
  role: 'admin',
});

const request = (url: string, secretRef?: string): HttpGetRequest => ({
  kind: 'httpGet',
  nodeId: NodeId.parse('fetch'),
  url,
  cacheTtlSeconds: 60,
  ...(secretRef === undefined ? {} : { secretRef: SecretRef.parse(secretRef) }),
});

const countingProxy = (answer: ProxyResult) => {
  const calls: { actor: Actor; request: ProxyRequest }[] = [];
  const proxy: Proxy = {
    get: (who, req) => {
      calls.push({ actor: who, request: req });
      return Promise.resolve(answer);
    },
  };
  return { proxy, calls };
};

describe('valueOfResponse', () => {
  it('turns JSON into a json value, and text and CSV into text', () => {
    expect(valueOfResponse(200, 'json', '{"rate":1.5}')).toEqual({
      ok: true,
      value: { type: 'json', value: { rate: 1.5 } },
    });
    expect(valueOfResponse(204, 'text', 'ok')).toEqual({
      ok: true,
      value: { type: 'text', value: 'ok' },
    });
    expect(valueOfResponse(200, 'csv', 'a,b\n1,2')).toEqual({
      ok: true,
      value: { type: 'text', value: 'a,b\n1,2' },
    });
  });

  it('fails on a status outside 2xx and on JSON that does not parse', () => {
    expect(valueOfResponse(500, 'json', '{}')).toEqual({ ok: false, code: UPSTREAM_STATUS });
    expect(valueOfResponse(302, 'text', '')).toEqual({ ok: false, code: UPSTREAM_STATUS });
    expect(valueOfResponse(200, 'json', '{oops')).toEqual({ ok: false, code: INVALID_RESPONSE });
  });
});

describe('the request pool', () => {
  it('makes identical requests once, even across cells and workspaces without a secret', async () => {
    const { proxy, calls } = countingProxy({
      ok: true,
      status: 200,
      contentType: 'json',
      body: '1',
      cached: 'miss',
    });
    const pool = createRequestPool(proxy);
    const results = await Promise.all([
      pool.fetch(actor('ws-a'), request('https://api.example.com/rate')),
      pool.fetch(actor('ws-a'), request('https://API.example.com:443/rate')),
      pool.fetch(actor('ws-b'), request('https://api.example.com/rate')),
    ]);
    expect(calls).toHaveLength(1);
    expect(results.every((result) => result.ok)).toBe(true);
    await pool.fetch(actor('ws-a'), request('https://api.example.com/rate'));
    expect(calls).toHaveLength(1);
    await pool.fetch(actor('ws-a'), request('https://api.example.com/other'));
    expect(calls).toHaveLength(2);
  });

  it('keeps requests with a secret apart per workspace, and passes the secret by reference', async () => {
    const { proxy, calls } = countingProxy({
      ok: true,
      status: 200,
      contentType: 'text',
      body: 'x',
      cached: 'miss',
    });
    const pool = createRequestPool(proxy);
    await pool.fetch(actor('ws-a'), request('https://api.example.com/rate', 'sec_a'));
    await pool.fetch(actor('ws-b'), request('https://api.example.com/rate', 'sec_a'));
    await pool.fetch(actor('ws-a'), request('https://api.example.com/rate', 'sec_a'));
    expect(calls).toHaveLength(2);
    expect(calls[0]?.request).toEqual({
      url: 'https://api.example.com/rate',
      cacheTtlSeconds: 60,
      secretRef: 'sec_a',
    });
    expect(calls.map((call) => call.actor.workspaceId)).toEqual(['ws-a', 'ws-b']);
  });

  it('reports a proxy error by its code, and a bad URL without a call', async () => {
    const { proxy, calls } = countingProxy({ ok: false, error: 'RATE_LIMITED' });
    const pool = createRequestPool(proxy);
    expect(await pool.fetch(actor('ws-a'), request('https://api.example.com/rate'))).toEqual({
      ok: false,
      code: 'RATE_LIMITED',
    });
    expect(await pool.fetch(actor('ws-a'), request('not a url'))).toEqual({
      ok: false,
      code: 'INVALID_URL',
    });
    expect(calls).toHaveLength(1);
  });
});
