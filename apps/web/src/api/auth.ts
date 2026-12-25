// The API's sign-in routes (apps/api/src/auth/routes.ts), typed by the contracts schemas.
import {
  LogoutResult,
  SessionInfo,
  type ApiError,
  type DevLoginRequest,
} from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

export interface AuthApi {
  /** Where the browser goes to sign in with single sign-on (the API redirects back to the app). */
  readonly loginUrl: string;
  /** Who is signed in, and the CSRF token for changes. */
  readonly getSession: () => Promise<ApiResult<SessionInfo>>;
  /** Signs in by email address (development only: the API offers it only in development mode). */
  readonly devLogin: (request: DevLoginRequest) => Promise<ApiResult<SessionInfo>>;
  /** Ends the session. */
  readonly logout: () => Promise<ApiResult<LogoutResult>>;
  /** Sends `token` with every change from now on; undefined when signed out. */
  readonly setCsrfToken: (token: string | undefined) => void;
  /** Calls `listener` with every error the API answers, from any request. */
  readonly onError: (listener: (error: ApiError) => void) => () => void;
}

export const authApi = (client: ApiClient): AuthApi => ({
  loginUrl: client.url('/auth/login'),
  getSession: () => client.get('/auth/session', SessionInfo),
  devLogin: (request) => client.mutate('POST', '/auth/dev-login', SessionInfo, { body: request }),
  logout: () => client.mutate('POST', '/auth/logout', LogoutResult),
  setCsrfToken: client.setCsrfToken,
  onError: client.onError,
});
