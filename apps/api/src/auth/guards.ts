import { CSRF_TOKEN_HEADER, type Role } from '@livetables/contracts';
import { hasRole } from '@livetables/server-core';
import type { Hono, MiddlewareHandler } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env.js';
import { errorResponse } from '../respond.js';
import { clearSessionCookie, readSessionToken } from './cookies.js';
import { csrfTokenFor, hashSessionToken, safeEqual, type AuthKeys } from './crypto.js';
import type { AuthStore } from './store.js';

/** Methods that never change state. Every other method is checked for CSRF. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The only CSRF exemptions, both POST and never reading a cookie:
 * - `/hooks/<token>` (P37): other servers call it, authenticated by its token and the HMAC
 *   signature of the body;
 * - `/email/unsubscribe/<token>` (P38): one-click unsubscribe (RFC 8058) from an email's
 *   List-Unsubscribe header, called by mail programs; the random token identifies the member and
 *   it can only turn their emails off.
 */
const CSRF_EXEMPT = /^\/(hooks|email\/unsubscribe)\/[^/]+$/;

/** Whether a request skips the CSRF check (only POST to a webhook or unsubscribe URL). */
export const isCsrfExempt = (method: string, path: string): boolean =>
  method === 'POST' && CSRF_EXEMPT.test(path);

/** Access guards: `requireRole(...)` and `allowAnonymous()`. Every route starts with one. */
const accessGuards = new WeakSet<MiddlewareHandler<AppEnv>>();

const markGuard = (guard: MiddlewareHandler<AppEnv>): MiddlewareHandler<AppEnv> => {
  accessGuards.add(guard);
  return guard;
};

/** Whether `handler` is an access guard made by `createGuards`. */
export const isAccessGuard = (handler: unknown): boolean =>
  typeof handler === 'function' && accessGuards.has(handler as MiddlewareHandler<AppEnv>);

export interface GuardDeps {
  readonly store: Pick<AuthStore, 'findSession'>;
  readonly keys: AuthKeys;
}

export const createGuards = ({ store, keys }: GuardDeps) => ({
  /**
   * Lets the request through only with a valid session whose member is not blocked and holds
   * one of `roles` in the database right now (checked on every request, so role changes and
   * blocks apply at once). Sets `actor` and `sessionHash` on the context.
   * 401 without a valid session, 403 when blocked or the role is not enough.
   */
  requireRole: (roles: readonly Role[]): MiddlewareHandler<AppEnv> =>
    markGuard(
      createMiddleware<AppEnv>(async (c, next) => {
        c.header('Cache-Control', 'no-store');
        const token = readSessionToken(c);
        if (token === undefined) return errorResponse(c, 'UNAUTHENTICATED', 'errors.auth.required');
        const sessionHash = hashSessionToken(keys, token);
        const session = await store.findSession(sessionHash);
        if (session === null) {
          clearSessionCookie(c);
          return errorResponse(c, 'UNAUTHENTICATED', 'errors.auth.required');
        }
        if (session.status === 'blocked') {
          return errorResponse(c, 'FORBIDDEN', 'errors.auth.blocked');
        }
        if (!hasRole(session.actor, roles)) {
          return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
        }
        c.set('actor', session.actor);
        c.set('sessionHash', sessionHash);
        await next();
      }),
    ),

  /** Marks a route as deliberately public (health check, starting a sign-in). */
  allowAnonymous: (): MiddlewareHandler<AppEnv> =>
    markGuard(
      createMiddleware<AppEnv>(async (c, next) => {
        c.header('Cache-Control', 'no-store');
        await next();
      }),
    ),
});

export type Guards = ReturnType<typeof createGuards>;

/**
 * CSRF protection for every state-changing request (anything but GET, HEAD, OPTIONS):
 * - refused when the browser says it comes from another site (Sec-Fetch-Site: cross-site);
 * - with a session cookie, the X-CSRF-Token header must equal the session's CSRF token
 *   (GET /auth/session gives it to the app);
 * - without one, the X-CSRF-Token header must still be present: a page on another origin cannot
 *   send a custom header without a CORS preflight, which the CORS middleware refuses.
 * Together with SameSite=Lax cookies and the strict CORS allowlist. 403 `errors.csrf.invalid`.
 * `POST /hooks/<token>` and `POST /email/unsubscribe/<token>` are exempt (see `isCsrfExempt`).
 */
export const csrfProtection = (keys: AuthKeys): MiddlewareHandler<AppEnv> =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (SAFE_METHODS.has(c.req.method) || isCsrfExempt(c.req.method, c.req.path)) {
      await next();
      return;
    }
    const sent = c.req.header(CSRF_TOKEN_HEADER) ?? '';
    const token = readSessionToken(c);
    const valid =
      c.req.header('Sec-Fetch-Site') !== 'cross-site' &&
      sent !== '' &&
      (token === undefined || safeEqual(sent, csrfTokenFor(keys, token)));
    if (!valid) return errorResponse(c, 'FORBIDDEN', 'errors.csrf.invalid');
    await next();
  });

/**
 * Throws unless every route of `app` starts with an access guard (`requireRole` or
 * `allowAnonymous`). Called when the app is built, so an unguarded route stops the API from
 * starting. Middleware for all paths (`app.use`) is not a route.
 */
export const assertEveryRouteGuarded = (app: Hono<AppEnv>): void => {
  const firstHandler = new Map<string, unknown>();
  for (const route of app.routes) {
    if (route.method === 'ALL' && route.path === '/*') continue;
    const key = `${route.method} ${route.path}`;
    if (!firstHandler.has(key)) firstHandler.set(key, route.handler);
  }
  const unguarded = [...firstHandler].filter(([, handler]) => !isAccessGuard(handler));
  if (unguarded.length > 0) {
    throw new Error(`routes without an access guard: ${unguarded.map(([k]) => k).join(', ')}`);
  }
};
