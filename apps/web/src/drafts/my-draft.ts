// The "My draft" indicator's data (P43), as a Zustand store: the signed-in member's own drafts of
// the open workbook (the open one, the one waiting for review, the last decided one) and
// submitting the open draft for review under a name.
import type { IdempotencyKey, MyDrafts, WorkbookId } from '@livetables/contracts';
import { createStore } from 'zustand/vanilla';
import type { DraftsApi } from '../api/drafts.js';
import type { ApiFailure } from '../api/failure.js';
import type { ScreenState } from '../ui/states.js';

export interface MyDraftState {
  readonly mine: ScreenState<MyDrafts>;
  /** A submit on its way: the button waits for it. */
  readonly busy: boolean;
  /** Why the last submit failed. */
  readonly error: ApiFailure | undefined;
}

export interface MyDraftStore {
  readonly getState: () => MyDraftState;
  readonly getInitialState: () => MyDraftState;
  readonly subscribe: (
    listener: (state: MyDraftState, previous: MyDraftState) => void,
  ) => () => void;
  /** Reloads the drafts; what is shown stays until the answer comes. */
  readonly refresh: () => Promise<void>;
  /** Submits the open draft under `name`, then reloads. True when it was submitted. */
  readonly submit: (name: string) => Promise<boolean>;
  readonly dismissError: () => void;
}

export interface MyDraftOptions {
  readonly api: DraftsApi;
  readonly workbookId: WorkbookId;
  /** A new Idempotency-Key for each submit. */
  readonly newKey: () => IdempotencyKey;
}

export const createMyDraftStore = ({ api, workbookId, newKey }: MyDraftOptions): MyDraftStore => {
  const state = createStore<MyDraftState>()(() => ({
    mine: { status: 'loading' },
    busy: false,
    error: undefined,
  }));
  /** The key of a submit that got no answer: trying again reuses it. */
  let unanswered: { readonly key: IdempotencyKey; readonly name: string } | undefined;

  const refresh = async () => {
    const result = await api.mine(workbookId);
    if (result.ok) state.setState({ mine: { status: 'ready', data: result.data } });
    else if (state.getState().mine.status !== 'ready') {
      state.setState({ mine: { status: 'error', error: result.error } });
    }
  };

  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,
    refresh,
    submit: async (name) => {
      state.setState({ busy: true, error: undefined });
      const key = unanswered?.name === name ? unanswered.key : newKey();
      const result = await api.submit(workbookId, { name }, key);
      unanswered = !result.ok && result.status === 0 ? { key, name } : undefined;
      if (!result.ok) {
        state.setState({ busy: false, error: result.error });
        return false;
      }
      state.setState({ busy: false });
      await refresh();
      return true;
    },
    dismissError: () => {
      state.setState({ error: undefined });
    },
  };
};
