import type { ApiEnv } from '@livetables/contracts/server-env';
import type { AuthDeps } from '../app.js';
import { createOidcClient } from './oidc.js';
import type { AuthStore } from './store.js';

export interface AuthRuntime {
  readonly store: AuthStore;
  /** Clock, epoch milliseconds. */
  readonly now: () => number;
  /** For requests to the identity provider; the global fetch by default. */
  readonly fetch?: typeof fetch;
}

/**
 * Sign-in settings from the validated environment: single sign-on when the OIDC variables are
 * set (always, outside development), the development login only when NODE_ENV=development.
 */
export const authDepsFromEnv = (env: ApiEnv, runtime: AuthRuntime): AuthDeps => {
  const development = env.NODE_ENV === 'development';
  const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_REDIRECT_URI } = env;
  const oidc =
    OIDC_ISSUER !== undefined &&
    OIDC_CLIENT_ID !== undefined &&
    OIDC_CLIENT_SECRET !== undefined &&
    OIDC_REDIRECT_URI !== undefined
      ? createOidcClient(
          {
            issuer: OIDC_ISSUER,
            clientId: OIDC_CLIENT_ID,
            clientSecret: OIDC_CLIENT_SECRET,
            redirectUri: OIDC_REDIRECT_URI,
          },
          runtime.fetch,
        )
      : null;
  if (oidc === null && !development) {
    throw new Error('single sign-on (OIDC_*) is required unless NODE_ENV=development');
  }
  return {
    store: runtime.store,
    sessionSecret: env.SESSION_SECRET,
    appUrl: env.PUBLIC_APP_URL,
    oidc,
    devLogin: development,
    now: runtime.now,
  };
};
