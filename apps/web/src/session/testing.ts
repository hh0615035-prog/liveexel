// Test helpers for sign-in: a fake AuthApi whose answers the test hands out one by one.
import { ApiError, RequestId, SessionInfo, type LogoutResult } from '@livetables/contracts';
import type { AuthApi } from '../api/auth.js';
import type { ApiResult } from '../api/client.js';
import type { ApiFailure } from '../api/failure.js';
import type { CurrentUser } from './session-store.js';

export const REQUEST_ID: RequestId = RequestId.parse('req_1');

export const SESSION: SessionInfo = SessionInfo.parse({
  user: { id: 'u_ada', email: 'ada@example.com', displayName: 'Ada Lovelace' },
  workspace: { id: 'w_ada', name: 'Analytical Engines' },
  role: 'admin',
  csrfToken: 'csrf-ada',
});

export const CURRENT: CurrentUser = {
  user: SESSION.user,
  workspace: SESSION.workspace,
  role: SESSION.role,
};

export const apiError = (code: ApiError['code'], message: string): ApiError =>
  ApiError.parse({ code, message, requestId: REQUEST_ID });

export const UNAUTHENTICATED = apiError('UNAUTHENTICATED', 'errors.auth.required');
export const BLOCKED = apiError('FORBIDDEN', 'errors.auth.blocked');

export const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data, requestId: REQUEST_ID });

export const failed = <T>(error: ApiFailure, status = 500): ApiResult<T> => ({
  ok: false,
  status,
  error,
});

/** A promise and the function that settles it. */
const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

/** A fake AuthApi: each call waits until the test answers it with `answer…`. */
export const fakeAuthApi = () => {
  const pending = {
    getSession: [] as ((result: ApiResult<SessionInfo>) => void)[],
    devLogin: [] as ((result: ApiResult<SessionInfo>) => void)[],
    logout: [] as ((result: ApiResult<LogoutResult>) => void)[],
  };
  const csrfTokens: (string | undefined)[] = [];
  const devLogins: unknown[] = [];
  const listeners = new Set<(error: ApiError) => void>();
  const wait = <T>(queue: ((result: ApiResult<T>) => void)[]) => {
    const { promise, resolve } = deferred<ApiResult<T>>();
    queue.push(resolve);
    return promise;
  };
  /** Settles the oldest waiting call of `queue`, then lets the store react. */
  const answer = async <T>(queue: ((result: ApiResult<T>) => void)[], result: ApiResult<T>) => {
    const settle = queue.shift();
    if (settle === undefined) throw new Error('no call is waiting');
    settle(result);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  const api: AuthApi = {
    loginUrl: 'https://api.example.com/auth/login',
    getSession: () => wait(pending.getSession),
    devLogin: (request) => {
      devLogins.push(request);
      return wait(pending.devLogin);
    },
    logout: () => wait(pending.logout),
    setCsrfToken: (token) => {
      csrfTokens.push(token);
    },
    onError: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    api,
    csrfTokens,
    devLogins,
    /** How many calls of each kind are waiting. */
    waiting: () => ({
      getSession: pending.getSession.length,
      devLogin: pending.devLogin.length,
      logout: pending.logout.length,
    }),
    answerSession: (result: ApiResult<SessionInfo>) => answer(pending.getSession, result),
    answerDevLogin: (result: ApiResult<SessionInfo>) => answer(pending.devLogin, result),
    answerLogout: (result: ApiResult<LogoutResult>) => answer(pending.logout, result),
    /** As if another request got this error from the API. */
    emitError: (error: ApiError) => {
      for (const listener of [...listeners]) listener(error);
    },
    listenerCount: () => listeners.size,
  };
};
