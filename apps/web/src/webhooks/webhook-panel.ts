// The webhook part of the cell settings panel (P37), as a Zustand store: the cell's active
// tokens, creating one and revoking one. A created token's URL and signing key are held only
// until the panel closes or the user dismisses them: the server cannot show them again.
import type {
  CellId,
  IdempotencyKey,
  WebhookId,
  WebhookSummary,
  WorkbookId,
} from '@livetables/contracts';
import { createStore } from 'zustand/vanilla';
import type { ApiFailure } from '../api/failure.js';
import type { WebhooksApi } from '../api/webhooks.js';
import type { ScreenState } from '../ui/states.js';

/** A new token as shown once: where to send, and the key to sign with. */
export interface RevealedWebhook {
  readonly id: WebhookId;
  readonly url: string;
  readonly signingKey: string;
}

export interface WebhookPanelState {
  /** The cell's active tokens; `disabled` when the server has webhooks turned off. */
  readonly list: ScreenState<readonly WebhookSummary[]> | { readonly status: 'disabled' };
  /** A change on its way: the buttons wait for it. */
  readonly busy: boolean;
  /** Why the last change failed. */
  readonly error: ApiFailure | undefined;
  /** The token created last, until dismissed. */
  readonly revealed: RevealedWebhook | undefined;
}

export interface WebhookPanelStore {
  readonly getState: () => WebhookPanelState;
  readonly getInitialState: () => WebhookPanelState;
  readonly subscribe: (
    listener: (state: WebhookPanelState, previous: WebhookPanelState) => void,
  ) => () => void;
  /** Loads the list (at start, and from "Try again"). */
  readonly refresh: () => Promise<void>;
  /** Creates a token, reveals it once, then reloads the list. True when it was created. */
  readonly create: () => Promise<boolean>;
  /** Revokes a token, then reloads the list. True when it was revoked. */
  readonly revoke: (id: WebhookId) => Promise<boolean>;
  /** Forgets the revealed URL and signing key. */
  readonly dismissRevealed: () => void;
  readonly dismissError: () => void;
}

export interface WebhookPanelOptions {
  readonly api: WebhooksApi;
  readonly workbookId: WorkbookId;
  readonly cellId: CellId;
  /** A new Idempotency-Key for each token created. */
  readonly newKey: () => IdempotencyKey;
}

/** Whether a failure says the server has webhooks turned off. */
export const isWebhooksDisabled = (error: ApiFailure): boolean =>
  'code' in error && error.code === 'NOT_FOUND' && error.message === 'errors.webhook.disabled';

export const createWebhookPanelStore = ({
  api,
  workbookId,
  cellId,
  newKey,
}: WebhookPanelOptions): WebhookPanelStore => {
  const state = createStore<WebhookPanelState>()(() => ({
    list: { status: 'loading' },
    busy: false,
    error: undefined,
    revealed: undefined,
  }));
  /**
   * The key of a create that got no answer: trying again reuses it, so the server does not make
   * a second token; it answers that the first one cannot be shown again (revoke it instead).
   */
  let unansweredCreate: IdempotencyKey | undefined;

  const refresh = async () => {
    state.setState({ list: { status: 'loading' } });
    const result = await api.list(workbookId, cellId);
    state.setState({
      list: result.ok
        ? { status: 'ready', data: result.data.webhooks }
        : isWebhooksDisabled(result.error)
          ? { status: 'disabled' }
          : { status: 'error', error: result.error },
    });
  };

  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,
    refresh,
    create: async () => {
      state.setState({ busy: true, error: undefined, revealed: undefined });
      const key = unansweredCreate ?? newKey();
      const result = await api.create(workbookId, cellId, key);
      unansweredCreate = !result.ok && result.status === 0 ? key : undefined;
      if (!result.ok) {
        state.setState({ busy: false, error: result.error });
        return false;
      }
      state.setState({
        busy: false,
        revealed: {
          id: result.data.webhook.id,
          url: api.hookUrl(result.data.path),
          signingKey: result.data.signingKey,
        },
      });
      await refresh();
      return true;
    },
    revoke: async (id) => {
      state.setState({ busy: true, error: undefined });
      const result = await api.revoke(workbookId, cellId, id);
      if (!result.ok) {
        state.setState({ busy: false, error: result.error });
        return false;
      }
      const { revealed } = state.getState();
      state.setState({ busy: false, revealed: revealed?.id === id ? undefined : revealed });
      await refresh();
      return true;
    },
    dismissRevealed: () => {
      state.setState({ revealed: undefined });
    },
    dismissError: () => {
      state.setState({ error: undefined });
    },
  };
};
