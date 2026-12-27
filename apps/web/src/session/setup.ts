import { aiApi } from '../api/ai.js';
import { authApi } from '../api/auth.js';
import { createApiClient, type FetchFunction } from '../api/client.js';
import { draftsApi } from '../api/drafts.js';
import { historyApi } from '../api/history.js';
import { membersApi } from '../api/members.js';
import { publicLinksApi } from '../api/public-links.js';
import { notificationsApi } from '../api/notifications.js';
import { proxyApi } from '../api/proxy.js';
import { secretsApi } from '../api/secrets.js';
import { webhooksApi } from '../api/webhooks.js';
import { workbooksApi } from '../api/workbooks.js';
import type { SessionSetup } from './SessionProvider.js';
import { createSessionStore } from './session-store.js';

export interface SessionSetupOptions {
  /** VITE_PUBLIC_API_URL; undefined: the app runs without sign-in. */
  readonly apiUrl: string | undefined;
  readonly fetch: FetchFunction;
  /** Offer the development login (development builds only). */
  readonly devLogin: boolean;
}

/**
 * Sign-in through the API at `apiUrl`: the session store (already asking the API who is signed
 * in), the login page's options and the workbook, secret, proxy test, webhook, notification,
 * member, public link, draft review, history and AI routes, which share the API client (and so the
 * session's CSRF token). Undefined without an API URL.
 */
export const createSessionSetup = ({
  apiUrl,
  fetch,
  devLogin,
}: SessionSetupOptions): SessionSetup | undefined => {
  if (apiUrl === undefined) return undefined;
  const client = createApiClient({ baseUrl: apiUrl, fetch });
  const api = authApi(client);
  const store = createSessionStore(api);
  void store.refresh();
  return {
    store,
    loginUrl: api.loginUrl,
    devLogin,
    workbooks: workbooksApi(client),
    secrets: secretsApi(client),
    proxy: proxyApi(client),
    webhooks: webhooksApi(client),
    notifications: notificationsApi(client),
    members: membersApi(client),
    publicLinks: publicLinksApi(client),
    drafts: draftsApi(client),
    history: historyApi(client),
    ai: aiApi(client),
  };
};
