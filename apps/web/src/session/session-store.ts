// Who is signed in (Zustand): the user, their workspace and their role there, or why nobody is.
// The app shows the login page whenever the state is not signedIn. The session itself is the
// API's HttpOnly cookie, which this code never sees; the CSRF token goes to the API client only.
import type { DevLoginRequest, Role, SessionInfo } from '@livetables/contracts';
import { createStore } from 'zustand/vanilla';
import type { AuthApi } from '../api/auth.js';
import type { ApiFailure } from '../api/failure.js';

/** The signed-in user, the workspace they work in, and their role there. */
export interface CurrentUser {
  readonly user: SessionInfo['user'];
  readonly workspace: SessionInfo['workspace'];
  readonly role: Role;
}

export type SessionState =
  /** Asking the API whether there is a session. */
  | { readonly status: 'checking' }
  /** The API could not say (no answer, server error): nothing to sign in to right now. */
  | { readonly status: 'unavailable'; readonly error: ApiFailure }
  /** No session. `error` explains a refused sign-in or an ended session. */
  | { readonly status: 'signedOut'; readonly pending: boolean; readonly error?: ApiFailure }
  /** Signed in. `error` explains a failed logout. */
  | {
      readonly status: 'signedIn';
      readonly current: CurrentUser;
      readonly pending: boolean;
      readonly error?: ApiFailure;
    };

export const CHECKING: SessionState = { status: 'checking' };

export interface SessionStore {
  readonly getState: () => SessionState;
  /** The state the store was created with (Zustand's React binding reads it). */
  readonly getInitialState: () => SessionState;
  readonly subscribe: (
    listener: (state: SessionState, previous: SessionState) => void,
  ) => () => void;
  /** Asks the API who is signed in (at start, and from "Try again"). */
  readonly refresh: () => Promise<void>;
  /** Signs in by email address (development only). Only while signed out and idle. */
  readonly devLogin: (request: DevLoginRequest) => Promise<void>;
  /** Ends the session. Only while signed in and idle. */
  readonly logout: () => Promise<void>;
  /** Hides the error the state carries. */
  readonly dismissError: () => void;
  /** Stops listening to the API's errors. */
  readonly dispose: () => void;
}

const isApiErrorWithCode = (failure: ApiFailure, code: string): boolean =>
  'code' in failure && failure.code === code;

/** The API's answer when the member is blocked in every workspace. */
const BLOCKED_MESSAGE = 'errors.auth.blocked';

/**
 * The session store. `initial` is the state before the first `refresh()` (other states are
 * for tests). Any later request that finds the session ended or the member blocked signs out.
 */
export const createSessionStore = (
  api: AuthApi,
  initial: SessionState = CHECKING,
): SessionStore => {
  const store = createStore<SessionState>()(() => initial);
  const set = (state: SessionState) => {
    store.setState(state, true);
  };
  // Each action takes a number; an answer is used only if no later action started meanwhile.
  let generation = 0;
  const begin = (): number => {
    generation += 1;
    return generation;
  };
  const current = (run: number) => run === generation;

  const signedIn = (info: SessionInfo) => {
    api.setCsrfToken(info.csrfToken);
    const { user, workspace, role } = info;
    set({ status: 'signedIn', current: { user, workspace, role }, pending: false });
  };
  const signedOut = (error?: ApiFailure) => {
    api.setCsrfToken(undefined);
    set(
      error === undefined
        ? { status: 'signedOut', pending: false }
        : { status: 'signedOut', pending: false, error },
    );
  };

  const stopListening = api.onError((error) => {
    const state = store.getState();
    // An action in progress handles its own answer.
    if (state.status !== 'signedIn' || state.pending) return;
    if (error.code === 'UNAUTHENTICATED' || error.message === BLOCKED_MESSAGE) {
      begin();
      signedOut(error);
    }
  });

  const refresh = async () => {
    const run = begin();
    set(CHECKING);
    const result = await api.getSession();
    if (!current(run)) return;
    if (result.ok) {
      signedIn(result.data);
    } else if (isApiErrorWithCode(result.error, 'UNAUTHENTICATED')) {
      signedOut();
    } else if (isApiErrorWithCode(result.error, 'FORBIDDEN')) {
      signedOut(result.error);
    } else {
      api.setCsrfToken(undefined);
      set({ status: 'unavailable', error: result.error });
    }
  };

  const devLogin = async (request: DevLoginRequest) => {
    const state = store.getState();
    if (state.status !== 'signedOut' || state.pending) return;
    const run = begin();
    set({ status: 'signedOut', pending: true });
    const result = await api.devLogin(request);
    if (!current(run)) return;
    if (result.ok) signedIn(result.data);
    else signedOut(result.error);
  };

  const logout = async () => {
    const state = store.getState();
    if (state.status !== 'signedIn' || state.pending) return;
    const run = begin();
    set({ status: 'signedIn', current: state.current, pending: true });
    const result = await api.logout();
    if (!current(run)) return;
    if (result.ok || isApiErrorWithCode(result.error, 'UNAUTHENTICATED')) {
      signedOut();
    } else {
      set({ status: 'signedIn', current: state.current, pending: false, error: result.error });
    }
  };

  const dismissError = () => {
    const state = store.getState();
    if (state.status === 'signedOut' && state.error !== undefined) {
      set({ status: 'signedOut', pending: state.pending });
    } else if (state.status === 'signedIn' && state.error !== undefined) {
      set({ status: 'signedIn', current: state.current, pending: state.pending });
    }
  };

  return {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    refresh,
    devLogin,
    logout,
    dismissError,
    dispose: stopListening,
  };
};
