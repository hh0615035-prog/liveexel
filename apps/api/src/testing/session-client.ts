// Test support only (excluded from the build): signs in through the development login and sends
// requests the way the web app would (session cookie plus CSRF header).
import { ErrorEnvelope, SessionInfo, successEnvelope } from '@livetables/contracts';
import type { Hono } from 'hono';
import type { AppEnv } from '../app-env.js';
import { setCookieValue } from './test-app.js';

/** Any value works as the CSRF header before signing in; it only has to be present. */
export const ANONYMOUS_CSRF = 'anonymous';

const SessionEnvelope = successEnvelope(SessionInfo);

export const devLoginRequest = (
  app: Hono<AppEnv>,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  app.request('/auth/dev-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': ANONYMOUS_CSRF, ...headers },
    body: JSON.stringify(body),
  });

export interface SignedIn {
  readonly token: string;
  readonly cookie: string;
  readonly info: SessionInfo;
  /** Sends a request with this session's cookie and CSRF token. */
  readonly request: (path: string, init?: RequestInit) => Promise<Response>;
}

/** A browser session for `token` (session cookie and, when known, its CSRF token). */
export const sessionFor = (
  app: Hono<AppEnv>,
  token: string,
  csrfToken?: string,
): SignedIn['request'] => {
  return async (path, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Cookie', `__Host-lt_session=${token}`);
    if (csrfToken !== undefined && !headers.has('X-CSRF-Token')) {
      headers.set('X-CSRF-Token', csrfToken);
    }
    return app.request(path, { ...init, headers });
  };
};

/** Signs in with the development login; fails the test if that does not work. */
export const devSignIn = async (
  app: Hono<AppEnv>,
  email: string,
  displayName?: string,
): Promise<SignedIn> => {
  const res = await devLoginRequest(
    app,
    displayName === undefined ? { email } : { email, displayName },
  );
  if (res.status !== 200) throw new Error(`dev login failed with ${String(res.status)}`);
  const token = setCookieValue(res, 'lt_session');
  if (token === undefined) throw new Error('no session cookie');
  const info = SessionEnvelope.parse(await res.json()).data;
  return {
    token,
    cookie: `__Host-lt_session=${token}`,
    info,
    request: sessionFor(app, token, info.csrfToken),
  };
};

/** The error of an error envelope response. */
export const errorOf = async (res: Response) => ErrorEnvelope.parse(await res.json()).error;

/** JSON request options with an Idempotency-Key. */
export const jsonMutation = (
  method: string,
  body?: unknown,
  key = 'test-key-0123456789',
): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
