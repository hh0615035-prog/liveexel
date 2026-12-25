import { authApi } from '../api/auth.js';
import { createApiClient, type FetchFunction } from '../api/client.js';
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
 * Sign-in through the API at `apiUrl`: the API client, the session store (already asking the API
 * who is signed in) and the login page's options. Undefined without an API URL.
 */
export const createSessionSetup = ({
  apiUrl,
  fetch,
  devLogin,
}: SessionSetupOptions): SessionSetup | undefined => {
  if (apiUrl === undefined) return undefined;
  const api = authApi(createApiClient({ baseUrl: apiUrl, fetch }));
  const store = createSessionStore(api);
  void store.refresh();
  return { store, loginUrl: api.loginUrl, devLogin };
};
