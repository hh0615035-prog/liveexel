// Test support only (excluded from the build): the real proxy of server-core, with all its
// checks, over a fake DNS and a fake upstream. Secrets come from a map instead of the vault.
import {
  createMemoryProxyCache,
  createProxy,
  type ProxyRateLimiter,
  type TransportRequest,
  type TransportResponse,
} from '@livetables/server-core/proxy';

/** Host names the fake DNS knows: one public API and one that points at cloud metadata. */
export const FAKE_DNS: Readonly<Record<string, readonly string[]>> = {
  'api.example.com': ['93.184.215.14'],
  'metadata.example.com': ['169.254.169.254'],
};

export const jsonResponse = (status: number, body: unknown): TransportResponse => ({
  status,
  contentType: 'application/json',
  body: new TextEncoder().encode(JSON.stringify(body)),
});

export interface FakeUpstream {
  /** Every request the proxy sent, headers included (the test can see the injected secret). */
  readonly requests: TransportRequest[];
  /** Secret values by `<workspaceId>/<secretRef>`. */
  readonly secrets: Map<string, string>;
  respond: (request: TransportRequest) => TransportResponse;
}

const allowAll: ProxyRateLimiter = { consume: () => Promise.resolve({ allowed: true }) };

export const createTestProxy = (limiters?: {
  user: ProxyRateLimiter;
  workspace: ProxyRateLimiter;
}) => {
  const upstream: FakeUpstream = {
    requests: [],
    secrets: new Map(),
    respond: () => jsonResponse(200, { ok: true }),
  };
  const proxy = createProxy({
    resolve: (hostname) => {
      const found = FAKE_DNS[hostname];
      return found === undefined ? Promise.reject(new Error('ENOTFOUND')) : Promise.resolve(found);
    },
    transport: (request) => {
      upstream.requests.push(request);
      return Promise.resolve(upstream.respond(request));
    },
    secrets: {
      useSecret: (actor, ref) => {
        const value = upstream.secrets.get(`${actor.workspaceId}/${ref}`);
        return Promise.resolve(
          value === undefined ? { status: 'not_found' as const } : { status: 'ok' as const, value },
        );
      },
    },
    requestLog: { logRequest: () => Promise.resolve(true) },
    limiters: limiters ?? { user: allowAll, workspace: allowAll },
    cache: createMemoryProxyCache(),
  });
  return { proxy, upstream };
};
