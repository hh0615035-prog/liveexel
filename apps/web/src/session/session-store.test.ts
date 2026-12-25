import { describe, expect, it } from 'vitest';
import { CHECKING, createSessionStore, type SessionState } from './session-store.js';
import {
  BLOCKED,
  CURRENT,
  SESSION,
  UNAUTHENTICATED,
  apiError,
  failed,
  fakeAuthApi,
  ok,
} from './testing.js';

const signedIn: SessionState = { status: 'signedIn', current: CURRENT, pending: false };
const signedOut: SessionState = { status: 'signedOut', pending: false };

const setup = (initial?: SessionState) => {
  const fake = fakeAuthApi();
  const store = createSessionStore(fake.api, initial);
  return { ...fake, store };
};

describe('session store: checking the session', () => {
  it('starts by checking', () => {
    expect(setup().store.getState()).toEqual(CHECKING);
  });

  it('signs in with the user, workspace and role, and hands the CSRF token to the client', async () => {
    const { store, answerSession, csrfTokens } = setup();
    void store.refresh();
    await answerSession(ok(SESSION));
    expect(store.getState()).toEqual(signedIn);
    // The token goes to the API client only, never into the state the UI reads.
    expect(JSON.stringify(store.getState())).not.toContain(SESSION.csrfToken);
    expect(csrfTokens).toEqual([SESSION.csrfToken]);
  });

  it('shows the login page, without an error, when there is no session', async () => {
    const { store, answerSession, csrfTokens } = setup();
    void store.refresh();
    await answerSession(failed(UNAUTHENTICATED, 401));
    expect(store.getState()).toEqual(signedOut);
    expect(csrfTokens).toEqual([undefined]);
  });

  it('shows the login page with the reason when the member is blocked', async () => {
    const { store, answerSession } = setup();
    void store.refresh();
    await answerSession(failed(BLOCKED, 403));
    expect(store.getState()).toEqual({ ...signedOut, error: BLOCKED });
  });

  it.each([
    ['no answer', { kind: 'network' } as const],
    ['a server error', apiError('INTERNAL', 'errors.internal')],
    ['a bad answer', { kind: 'badResponse', status: 502 } as const],
  ])('says the session cannot be checked after %s', async (_name, error) => {
    const { store, answerSession, csrfTokens } = setup();
    void store.refresh();
    await answerSession(failed(error));
    expect(store.getState()).toEqual({ status: 'unavailable', error });
    expect(csrfTokens).toEqual([undefined]);
  });

  it('checks again from "Try again"', async () => {
    const { store, answerSession } = setup();
    void store.refresh();
    await answerSession(failed({ kind: 'network' }));
    void store.refresh();
    expect(store.getState()).toEqual(CHECKING);
    await answerSession(ok(SESSION));
    expect(store.getState()).toEqual(signedIn);
  });

  it('uses only the answer of the latest check', async () => {
    const { store, answerSession } = setup();
    void store.refresh();
    void store.refresh();
    await answerSession(failed(UNAUTHENTICATED, 401));
    expect(store.getState()).toEqual(CHECKING);
    await answerSession(ok(SESSION));
    expect(store.getState()).toEqual(signedIn);
  });
});

describe('session store: development login', () => {
  it('waits, then signs in', async () => {
    const { store, answerDevLogin, devLogins, csrfTokens } = setup(signedOut);
    void store.devLogin({ email: 'ada@example.com' });
    expect(store.getState()).toEqual({ status: 'signedOut', pending: true });
    await answerDevLogin(ok(SESSION));
    expect(store.getState()).toEqual(signedIn);
    expect(devLogins).toEqual([{ email: 'ada@example.com' }]);
    expect(csrfTokens).toEqual([SESSION.csrfToken]);
  });

  it('keeps the login page with the reason when refused, and clears it on the next try', async () => {
    const { store, answerDevLogin } = setup(signedOut);
    void store.devLogin({ email: 'ada@example.com' });
    await answerDevLogin(failed(BLOCKED, 403));
    expect(store.getState()).toEqual({ ...signedOut, error: BLOCKED });
    void store.devLogin({ email: 'ada@example.com' });
    expect(store.getState()).toEqual({ status: 'signedOut', pending: true });
  });

  it('sends one sign-in at a time, and none while signed in or checking', async () => {
    const { store, waiting, answerDevLogin } = setup(signedOut);
    void store.devLogin({ email: 'ada@example.com' });
    void store.devLogin({ email: 'bob@example.com' });
    expect(waiting().devLogin).toBe(1);
    await answerDevLogin(ok(SESSION));
    void store.devLogin({ email: 'bob@example.com' });
    expect(waiting().devLogin).toBe(0);
    expect(store.getState()).toEqual(signedIn);
    expect(setup().store.getState()).toEqual(CHECKING);
    const checking = setup();
    void checking.store.devLogin({ email: 'bob@example.com' });
    expect(checking.waiting().devLogin).toBe(0);
  });
});

describe('session store: logout', () => {
  it('waits, then signs out and forgets the CSRF token', async () => {
    const { store, answerLogout, csrfTokens } = setup(signedIn);
    void store.logout();
    expect(store.getState()).toEqual({ ...signedIn, pending: true });
    await answerLogout(ok({ signedOut: true }));
    expect(store.getState()).toEqual(signedOut);
    expect(csrfTokens).toEqual([undefined]);
  });

  it('signs out when the session had already ended', async () => {
    const { store, answerLogout } = setup(signedIn);
    void store.logout();
    await answerLogout(failed(UNAUTHENTICATED, 401));
    expect(store.getState()).toEqual(signedOut);
  });

  it('stays signed in with the reason when the logout fails', async () => {
    const { store, answerLogout, csrfTokens } = setup(signedIn);
    void store.logout();
    await answerLogout(failed({ kind: 'network' }, 0));
    expect(store.getState()).toEqual({ ...signedIn, error: { kind: 'network' } });
    expect(csrfTokens).toEqual([]);
    store.dismissError();
    expect(store.getState()).toEqual(signedIn);
  });

  it('logs out once at a time, and not when signed out', () => {
    const { store, waiting } = setup(signedIn);
    void store.logout();
    void store.logout();
    expect(waiting().logout).toBe(1);
    const out = setup(signedOut);
    void out.store.logout();
    expect(out.waiting().logout).toBe(0);
  });
});

describe('session store: errors from other requests', () => {
  it.each([
    ['the session ended', UNAUTHENTICATED],
    ['the member was blocked', BLOCKED],
  ])('signs out when %s', (_name, error) => {
    const { store, emitError, csrfTokens } = setup(signedIn);
    emitError(error);
    expect(store.getState()).toEqual({ ...signedOut, error });
    expect(csrfTokens).toEqual([undefined]);
  });

  it('ignores other errors', () => {
    const { store, emitError } = setup(signedIn);
    emitError(apiError('FORBIDDEN', 'errors.auth.forbidden'));
    emitError(apiError('CONFLICT', 'errors.workbook.revisionConflict'));
    expect(store.getState()).toEqual(signedIn);
  });

  it('leaves an action in progress to handle its own answer', async () => {
    const { store, emitError, answerLogout } = setup(signedIn);
    void store.logout();
    emitError(UNAUTHENTICATED);
    expect(store.getState()).toEqual({ ...signedIn, pending: true });
    await answerLogout(failed(UNAUTHENTICATED, 401));
    expect(store.getState()).toEqual(signedOut);
  });

  it('ignores errors while signed out', () => {
    const { store, emitError } = setup(signedOut);
    emitError(UNAUTHENTICATED);
    expect(store.getState()).toEqual(signedOut);
  });

  it('leaves a session check to its own answer', async () => {
    const { store, emitError, answerSession } = setup(signedIn);
    void store.refresh();
    emitError(UNAUTHENTICATED);
    expect(store.getState()).toEqual(CHECKING);
    await answerSession(ok(SESSION));
    expect(store.getState()).toEqual(signedIn);
  });

  it('stops listening when disposed', () => {
    const { store, emitError, listenerCount } = setup(signedIn);
    expect(listenerCount()).toBe(1);
    store.dispose();
    expect(listenerCount()).toBe(0);
    emitError(UNAUTHENTICATED);
    expect(store.getState()).toEqual(signedIn);
  });
});

describe('session store: dismissing errors', () => {
  it('hides the error of the login page', () => {
    const { store } = setup({ ...signedOut, error: BLOCKED });
    store.dismissError();
    expect(store.getState()).toEqual(signedOut);
  });

  it('changes nothing without an error', () => {
    const { store } = setup(signedIn);
    const before = store.getState();
    store.dismissError();
    expect(store.getState()).toBe(before);
  });
});
