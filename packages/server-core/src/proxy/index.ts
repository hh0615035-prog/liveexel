// The REST GET proxy, imported as `@livetables/server-core/proxy` by the API (the editor's "Test
// request") and the worker (block evaluation). It is the one code path, besides the worker, that
// decrypts secrets: the secret goes into a request header and never comes back out.
import { lookup } from 'node:dns/promises';
import type { Database } from '../db/database.js';
import { createRequestLogRepository } from '../repositories/request-log.js';
import { createPostgresSecretAccess, type VaultKeyring } from '../vault/secret-access.js';
import { createMemoryProxyCache, type ProxyCache } from './cache.js';
import { createProxy, type Proxy, type ProxyRateLimiter, type Resolver } from './proxy.js';
import { httpsTransport, type Transport } from './transport.js';

export { isBlockedAddress } from './address-guard.js';
export { createMemoryProxyCache, type CachedResponse, type ProxyCache } from './cache.js';
export {
  createProxy,
  proxyCacheKey,
  proxyContentTypeOf,
  type Proxy,
  type ProxyDeps,
  type ProxyRateLimiter,
  type ProxyRequest,
  type ProxyResult,
  type Resolver,
} from './proxy.js';
export {
  httpsTransport,
  TransportError,
  type Transport,
  type TransportRequest,
  type TransportResponse,
} from './transport.js';
export { checkProxyUrl } from './url-guard.js';

/** All addresses of a host name, as the system resolver returns them. */
export const systemResolver: Resolver = async (hostname) => {
  const found = await lookup(hostname, { all: true, verbatim: true });
  return found.map((entry) => entry.address);
};

export interface PostgresProxyOptions {
  readonly limiters: { readonly user: ProxyRateLimiter; readonly workspace: ProxyRateLimiter };
  /** One cache per process by default. */
  readonly cache?: ProxyCache;
  readonly resolve?: Resolver;
  readonly transport?: Transport;
}

/** The proxy with secrets and request_log in PostgreSQL. */
export const createPostgresProxy = (
  db: Database,
  keyring: VaultKeyring,
  options: PostgresProxyOptions,
): Proxy =>
  createProxy({
    resolve: options.resolve ?? systemResolver,
    transport: options.transport ?? httpsTransport,
    secrets: createPostgresSecretAccess(db, keyring),
    requestLog: createRequestLogRepository(db),
    limiters: options.limiters,
    cache: options.cache ?? createMemoryProxyCache(),
  });
