import {
  DevLoginRequest,
  WorkspaceId,
  loginFlowLifetimeSeconds,
  newId,
  sessionLifetimeSeconds,
  type IdGenerator,
  type SessionInfo,
} from '@livetables/contracts';
import type { Logger } from '@livetables/logger';
import { ANY_ROLE, type Actor, type VerifiedIdentity } from '@livetables/server-core';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../app-env.js';
import { readJsonBody } from '../request-body.js';
import { errorResponse, successResponse } from '../respond.js';
import {
  clearSessionCookie,
  readSessionToken,
  setLoginCookie,
  setSessionCookie,
  takeLoginCookie,
} from './cookies.js';
import {
  csrfTokenFor,
  hashSessionToken,
  pkceChallenge,
  randomToken,
  safeEqual,
  type AuthKeys,
} from './crypto.js';
import type { Guards } from './guards.js';
import { devUserId, oidcUserId } from './identity.js';
import { OidcError, type OidcClient } from './oidc.js';
import type { AuthStore } from './store.js';

const MS_PER_SECOND = 1000;

export interface AuthRouteDeps {
  readonly store: AuthStore;
  readonly keys: AuthKeys;
  readonly guards: Guards;
  /** PUBLIC_APP_URL: where the browser goes after signing in with single sign-on. */
  readonly appUrl: string;
  /** Single sign-on; null when not configured (allowed only in development). */
  readonly oidc: OidcClient | null;
  /** Registers POST /auth/dev-login. True only when NODE_ENV=development. */
  readonly devLogin: boolean;
  /** Clock, epoch milliseconds. */
  readonly now: () => number;
  /** IDs for new personal workspaces. */
  readonly generateId: IdGenerator;
  readonly logger: Logger;
}

type SignInOutcome =
  | { readonly ok: true; readonly actor: Actor; readonly token: string }
  | { readonly ok: false; readonly response: Response };

/**
 * Sign-in routes:
 * - GET /auth/login: starts single sign-on (redirect to the identity provider, with PKCE).
 * - GET /auth/callback: the provider's redirect back; creates the session, then redirects to
 *   the app. The user and a personal workspace (where they are admin) are created on first login.
 * - POST /auth/dev-login: development only (NODE_ENV=development); signs in by email address.
 * - GET /auth/session: who is signed in, and the CSRF token for state-changing requests.
 * - POST /auth/logout: ends the session.
 * Login, refused logins and logout are written to security_log.
 */
export const registerAuthRoutes = (app: Hono<AppEnv>, deps: AuthRouteDeps): void => {
  const { store, keys, guards, logger } = deps;

  /** A new session for `actor`; any session the browser still had is ended (no fixation). */
  const startSession = async (c: Context<AppEnv>, actor: Actor): Promise<string | null> => {
    const previous = readSessionToken(c);
    if (previous !== undefined) await store.deleteSession(hashSessionToken(keys, previous));
    const token = randomToken();
    const created = await store.createSession(
      hashSessionToken(keys, token),
      actor,
      sessionLifetimeSeconds,
    );
    if (!created) return null;
    setSessionCookie(c, token);
    return token;
  };

  const signIn = async (
    c: Context<AppEnv>,
    identity: VerifiedIdentity,
    method: 'oidc' | 'development',
  ): Promise<SignInOutcome> => {
    const result = await store.signIn(identity);
    if (result.status === 'email_taken') {
      logger.warn(
        { requestId: c.get('requestId'), method },
        'sign-in refused: the email address belongs to another account',
      );
      return { ok: false, response: errorResponse(c, 'CONFLICT', 'errors.auth.emailTaken') };
    }
    const blocked = () => ({
      ok: false as const,
      response: errorResponse(c, 'FORBIDDEN', 'errors.auth.blocked'),
    });
    if (result.status === 'blocked') {
      await store.logSecurityEvent(result.actor, 'auth.login_refused', {
        method,
        reason: 'blocked',
      });
      return blocked();
    }
    const token = await startSession(c, result.actor);
    // Blocked between sign-in and session creation.
    if (token === null) return blocked();
    await store.logSecurityEvent(result.actor, 'auth.login', {
      method,
      firstLogin: result.firstLogin,
    });
    return { ok: true, actor: result.actor, token };
  };

  const sessionInfo = async (actor: Actor, token: string): Promise<SessionInfo | null> => {
    const [user, workspace] = await Promise.all([
      store.getCurrentUser(actor),
      store.getWorkspace(actor),
    ]);
    if (user === null || workspace === null) return null;
    return { user, workspace, role: actor.role, csrfToken: csrfTokenFor(keys, token) };
  };

  const personalWorkspaceId = () => newId(WorkspaceId, deps.generateId);

  const providerUnavailable = (c: Context<AppEnv>, error: OidcError) => {
    logger.warn({ requestId: c.get('requestId'), reason: error.message }, 'single sign-on failed');
    return error.kind === 'rejected'
      ? errorResponse(c, 'VALIDATION', 'errors.auth.loginFailed')
      : errorResponse(c, 'UPSTREAM_FAILED', 'errors.auth.providerUnavailable');
  };

  app.get('/auth/login', guards.allowAnonymous(), async (c) => {
    if (deps.oidc === null) return errorResponse(c, 'NOT_FOUND', 'errors.auth.ssoNotConfigured');
    const flow = {
      state: randomToken(),
      nonce: randomToken(),
      verifier: randomToken(),
      expiresAt: deps.now() + loginFlowLifetimeSeconds * MS_PER_SECOND,
    };
    let url: string;
    try {
      url = await deps.oidc.authorizationUrl({
        state: flow.state,
        nonce: flow.nonce,
        codeChallenge: pkceChallenge(flow.verifier),
      });
    } catch (error) {
      if (error instanceof OidcError) return providerUnavailable(c, error);
      throw error;
    }
    setLoginCookie(c, keys, flow);
    return c.redirect(url, 302);
  });

  app.get('/auth/callback', guards.allowAnonymous(), async (c) => {
    if (deps.oidc === null) return errorResponse(c, 'NOT_FOUND', 'errors.auth.ssoNotConfigured');
    const flow = takeLoginCookie(c, keys, deps.now());
    const state = c.req.query('state') ?? '';
    const code = c.req.query('code') ?? '';
    // An `error` from the provider (the user cancelled, 2FA failed, ...) is not echoed back.
    if (
      flow === null ||
      c.req.query('error') !== undefined ||
      code === '' ||
      !safeEqual(state, flow.state)
    ) {
      return errorResponse(c, 'VALIDATION', 'errors.auth.loginFailed');
    }
    let identity;
    try {
      identity = await deps.oidc.exchangeCode({
        code,
        verifier: flow.verifier,
        nonce: flow.nonce,
      });
    } catch (error) {
      if (error instanceof OidcError) return providerUnavailable(c, error);
      throw error;
    }
    const outcome = await signIn(
      c,
      {
        userId: oidcUserId(identity.issuer, identity.subject),
        email: identity.email,
        displayName: identity.name ?? '',
        personalWorkspaceId: personalWorkspaceId(),
        emailVerified: identity.emailVerified,
      },
      'oidc',
    );
    if (!outcome.ok) return outcome.response;
    return c.redirect(deps.appUrl, 302);
  });

  if (deps.devLogin) {
    app.post('/auth/dev-login', guards.allowAnonymous(), async (c) => {
      const body = await readJsonBody(c, DevLoginRequest);
      if (body === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
      const outcome = await signIn(
        c,
        {
          userId: devUserId(body.email),
          email: body.email,
          displayName: body.displayName ?? '',
          personalWorkspaceId: personalWorkspaceId(),
        },
        'development',
      );
      if (!outcome.ok) return outcome.response;
      const info = await sessionInfo(outcome.actor, outcome.token);
      if (info === null) return errorResponse(c, 'UNAUTHENTICATED', 'errors.auth.required');
      return successResponse(c, info);
    });
  }

  app.get('/auth/session', guards.requireRole(ANY_ROLE), async (c) => {
    const token = readSessionToken(c);
    const info = token === undefined ? null : await sessionInfo(c.get('actor'), token);
    if (info === null) return errorResponse(c, 'UNAUTHENTICATED', 'errors.auth.required');
    return successResponse(c, info);
  });

  app.post('/auth/logout', guards.requireRole(ANY_ROLE), async (c) => {
    const actor = c.get('actor');
    await store.deleteSession(c.get('sessionHash'));
    clearSessionCookie(c);
    await store.logSecurityEvent(actor, 'auth.logout');
    return successResponse(c, { signedOut: true });
  });
};
