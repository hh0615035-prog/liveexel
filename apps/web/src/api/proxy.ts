// The API's proxy test route (apps/api/src/proxy/routes.ts): one GET through the server's proxy
// for the httpGet block form's "Test request" button. The browser sends the secretRef only; the
// server injects the secret, and no answer carries it back.
import { ProxyTestResult, type ProxyTestRequest } from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

export interface ProxyApi {
  /** Runs the request now (never from the server's cache) and returns a preview. */
  readonly test: (request: ProxyTestRequest) => Promise<ApiResult<ProxyTestResult>>;
}

export const proxyApi = (client: ApiClient): ProxyApi => ({
  test: (request) => client.mutate('POST', '/proxy/test', ProxyTestResult, { body: request }),
});
