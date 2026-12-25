import {
  OidcLoginFlow,
  loginFlowLifetimeSeconds,
  sessionLifetimeSeconds,
} from '@livetables/contracts';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { CookieOptions } from 'hono/utils/cookie';
import { TOKEN_PATTERN, signValue, verifySignedValue, type AuthKeys } from './crypto.js';

/**
 * Cookies of the API. Both use the `__Host-` prefix (Secure, Path=/, no Domain: only this exact
 * host gets them), HttpOnly (page scripts cannot read them) and SameSite=Lax (not sent on
 * cross-site requests other than top-level navigations).
 */

/** Holds the session token. Sent as `__Host-lt_session`. */
export const SESSION_COOKIE = 'lt_session';
/** Holds the signed state, nonce and PKCE verifier of a started sign-in. `__Host-lt_login`. */
export const LOGIN_COOKIE = 'lt_login';

const baseOptions = {
  prefix: 'host',
  secure: true,
  path: '/',
  httpOnly: true,
  sameSite: 'Lax',
} as const satisfies CookieOptions;

/** The session token from the cookie, if it has the shape of one. */
export const readSessionToken = (c: Context): string | undefined => {
  const token = getCookie(c, SESSION_COOKIE, 'host');
  return token !== undefined && TOKEN_PATTERN.test(token) ? token : undefined;
};

export const setSessionCookie = (c: Context, token: string): void => {
  setCookie(c, SESSION_COOKIE, token, { ...baseOptions, maxAge: sessionLifetimeSeconds });
};

export const clearSessionCookie = (c: Context): void => {
  deleteCookie(c, SESSION_COOKIE, baseOptions);
};

export const setLoginCookie = (c: Context, keys: AuthKeys, flow: OidcLoginFlow): void => {
  setCookie(c, LOGIN_COOKIE, signValue(keys.loginCookie, JSON.stringify(flow)), {
    ...baseOptions,
    maxAge: loginFlowLifetimeSeconds,
  });
};

/**
 * The started sign-in, if the cookie is present, correctly signed and not expired. The cookie is
 * always removed: a sign-in can be completed once.
 */
export const takeLoginCookie = (c: Context, keys: AuthKeys, now: number): OidcLoginFlow | null => {
  const value = getCookie(c, LOGIN_COOKIE, 'host');
  deleteCookie(c, LOGIN_COOKIE, baseOptions);
  if (value === undefined) return null;
  const payload = verifySignedValue(keys.loginCookie, value);
  if (payload === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  const flow = OidcLoginFlow.safeParse(parsed);
  if (!flow.success || flow.data.expiresAt <= now) return null;
  return flow.data;
};
