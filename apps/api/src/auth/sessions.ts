// Starting a browser session and describing it, shared by sign-in (auth/routes.ts) and by
// accepting an invitation (P39, invitations/routes.ts), which moves the session to the
// invitation's workspace.
import { sessionLifetimeSeconds, type SessionInfo } from '@livetables/contracts';
import type { Actor } from '@livetables/server-core';
import type { Context } from 'hono';
import type { AppEnv } from '../app-env.js';
import { readSessionToken, setSessionCookie } from './cookies.js';
import { csrfTokenFor, hashSessionToken, randomToken, type AuthKeys } from './crypto.js';
import type { AuthStore } from './store.js';

/**
 * A new session for `actor`; any session the browser still had is ended (no fixation). Null when
 * the member is blocked (no session is made).
 */
export const startSession = async (
  c: Context<AppEnv>,
  store: Pick<AuthStore, 'createSession' | 'deleteSession'>,
  keys: AuthKeys,
  actor: Actor,
): Promise<string | null> => {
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

/** Who is signed in where, with the CSRF token of the session `token`. */
export const sessionInfoFor = async (
  store: Pick<AuthStore, 'getCurrentUser' | 'getWorkspace'>,
  keys: AuthKeys,
  actor: Actor,
  token: string,
): Promise<SessionInfo | null> => {
  const [user, workspace] = await Promise.all([
    store.getCurrentUser(actor),
    store.getWorkspace(actor),
  ]);
  if (user === null || workspace === null) return null;
  return { user, workspace, role: actor.role, csrfToken: csrfTokenFor(keys, token) };
};
