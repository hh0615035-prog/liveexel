// The Secrets screen's state (Zustand): the workspace's secrets as metadata, and adding,
// replacing and deleting them through the API. A typed value only passes through `create` and
// `replace` on its way to the server: it is never kept in the state, so nothing can show it again.
import type { IdempotencyKey, SecretRef, SecretSummary } from '@livetables/contracts';
import { createStore } from 'zustand/vanilla';
import type { ApiFailure } from '../api/failure.js';
import type { SecretsApi } from '../api/secrets.js';
import type { ScreenState } from '../ui/states.js';

export interface SecretListState {
  readonly list: ScreenState<readonly SecretSummary[]>;
  /** A change on its way: the buttons wait for it. */
  readonly busy: boolean;
  /** Why the last change failed. */
  readonly error: ApiFailure | undefined;
}

export interface SecretListStore {
  readonly getState: () => SecretListState;
  readonly getInitialState: () => SecretListState;
  readonly subscribe: (
    listener: (state: SecretListState, previous: SecretListState) => void,
  ) => () => void;
  /** Loads the list (at start, and from "Try again"). */
  readonly refresh: () => Promise<void>;
  /** Stores a new secret, then reloads the list. True when it was stored. */
  readonly create: (name: string, value: string) => Promise<boolean>;
  /** Stores a new value for a secret, then reloads the list. True when it was stored. */
  readonly replace: (id: SecretRef, value: string) => Promise<boolean>;
  /** Deletes a secret, then reloads the list. True when it was deleted. */
  readonly remove: (id: SecretRef) => Promise<boolean>;
  readonly dismissError: () => void;
}

export interface SecretListOptions {
  readonly api: SecretsApi;
  /** A new Idempotency-Key for each secret created. */
  readonly newKey: () => IdempotencyKey;
}

export const createSecretListStore = ({ api, newKey }: SecretListOptions): SecretListStore => {
  const state = createStore<SecretListState>()(() => ({
    list: { status: 'loading' },
    busy: false,
    error: undefined,
  }));
  /**
   * The key of a create that got no answer: sending the same secret again reuses it, so the
   * server answers with the secret the first attempt may have stored instead of a second one.
   */
  let unansweredCreate: { readonly name: string; readonly key: IdempotencyKey } | undefined;

  const refresh = async () => {
    state.setState({ list: { status: 'loading' } });
    const result = await api.list();
    state.setState({
      list: result.ok
        ? { status: 'ready', data: result.data.secrets }
        : { status: 'error', error: result.error },
    });
  };

  /** Runs one change; on success reloads the list. */
  const change = async (
    send: () => Promise<{ readonly ok: boolean; readonly error?: ApiFailure }>,
  ) => {
    state.setState({ busy: true, error: undefined });
    const result = await send();
    if (!result.ok) {
      state.setState({ busy: false, error: result.error });
      return false;
    }
    state.setState({ busy: false });
    await refresh();
    return true;
  };

  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,
    refresh,
    create: (name, value) =>
      change(async () => {
        const key = unansweredCreate?.name === name ? unansweredCreate.key : newKey();
        const result = await api.create({ name, value }, key);
        unansweredCreate = !result.ok && result.status === 0 ? { name, key } : undefined;
        return result.ok ? { ok: true } : { ok: false, error: result.error };
      }),
    replace: (id, value) =>
      change(async () => {
        const result = await api.replace(id, value);
        return result.ok ? { ok: true } : { ok: false, error: result.error };
      }),
    remove: (id) =>
      change(async () => {
        const result = await api.remove(id);
        return result.ok ? { ok: true } : { ok: false, error: result.error };
      }),
    dismissError: () => {
      state.setState({ error: undefined });
    },
  };
};
