// The workbook list screen's state (Zustand): the workspace's workbooks, and creating and
// deleting them through the API. Kept apart from the components so it is tested without a DOM.
import type { IdGenerator, WorkbookId, WorkbookSummary } from '@livetables/contracts';
import { createStore } from 'zustand/vanilla';
import type { ApiFailure } from '../api/failure.js';
import type { WorkbooksApi } from '../api/workbooks.js';
import type { ScreenState } from '../ui/states.js';
import { emptyWorkbook } from '../workbook/empty-workbook.js';
import type { QueueStorage } from '../workbook/offline-queue.js';

export interface WorkbookListState {
  readonly list: ScreenState<readonly WorkbookSummary[]>;
  /** A create or delete on its way: the buttons wait for it. */
  readonly busy: boolean;
  /** Why the last create or delete failed. */
  readonly error: ApiFailure | undefined;
}

export type CreateResult =
  | { readonly ok: true; readonly id: WorkbookId }
  | { readonly ok: false; readonly error: ApiFailure };

export interface WorkbookListStore {
  readonly getState: () => WorkbookListState;
  readonly getInitialState: () => WorkbookListState;
  readonly subscribe: (
    listener: (state: WorkbookListState, previous: WorkbookListState) => void,
  ) => () => void;
  /** Loads the list (at start, and from "Try again"). */
  readonly refresh: () => Promise<void>;
  /** Creates an empty workbook named `name` in `workspaceId`. */
  readonly create: (name: string, workspaceId: string) => Promise<CreateResult>;
  /** Deletes a workbook, forgets its unsent changes on this device, and reloads the list. */
  readonly remove: (id: WorkbookId) => Promise<boolean>;
  readonly dismissError: () => void;
}

export interface WorkbookListOptions {
  readonly api: Pick<WorkbooksApi, 'list' | 'create' | 'remove'>;
  readonly queue: QueueStorage;
  readonly newId: IdGenerator;
}

export const createWorkbookListStore = ({
  api,
  queue,
  newId,
}: WorkbookListOptions): WorkbookListStore => {
  const state = createStore<WorkbookListState>()(() => ({
    list: { status: 'loading' },
    busy: false,
    error: undefined,
  }));

  const refresh = async () => {
    state.setState({ list: { status: 'loading' } });
    const result = await api.list();
    state.setState({
      list: result.ok
        ? { status: 'ready', data: result.data.workbooks }
        : { status: 'error', error: result.error },
    });
  };

  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,
    refresh,
    create: async (name, workspaceId) => {
      state.setState({ busy: true, error: undefined });
      const result = await api.create(emptyWorkbook(name, newId, workspaceId));
      state.setState({ busy: false, error: result.ok ? undefined : result.error });
      return result.ok ? { ok: true, id: result.data.id } : { ok: false, error: result.error };
    },
    remove: async (id) => {
      state.setState({ busy: true, error: undefined });
      const result = await api.remove(id);
      if (!result.ok) {
        state.setState({ busy: false, error: result.error });
        return false;
      }
      await queue.remove(id).catch(() => undefined);
      state.setState({ busy: false });
      await refresh();
      return true;
    },
    dismissError: () => {
      state.setState({ error: undefined });
    },
  };
};
