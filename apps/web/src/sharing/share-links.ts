// The Share dialog's data (P40), as a Zustand store: a workbook's public view links, creating
// one and revoking one. A created link is held only until the dialog closes or the user hides
// it: the server keeps only its hash and cannot show it again.
import {
  type CreatePublicLinkRequest,
  type IdempotencyKey,
  type PublicLinkId,
  type PublicLinkSummary,
  type TableId,
  type WorkbookId,
} from '@livetables/contracts';
import { createStore } from 'zustand/vanilla';
import type { ApiFailure } from '../api/failure.js';
import type { PublicLinksApi } from '../api/public-links.js';
import type { ScreenState } from '../ui/states.js';

/** How long a new link works: until revoked, or this many days (at most maxPublicLinkExpiryDays, checked by a test). */
export const EXPIRY_CHOICES = ['never', '1', '7', '30', '365'] as const;
export type ExpiryChoice = (typeof EXPIRY_CHOICES)[number];

const MS_PER_DAY = 86_400_000;

/** The request for a link to `tableId` (null: the whole workbook) that lasts `expiry`. */
export const createRequestOf = (
  tableId: TableId | null,
  expiry: ExpiryChoice,
  now: number,
): CreatePublicLinkRequest => ({
  tableId,
  expiresAt: expiry === 'never' ? null : new Date(now + Number(expiry) * MS_PER_DAY).toISOString(),
});

/** A new link as shown once. */
export interface RevealedLink {
  readonly id: PublicLinkId;
  readonly url: string;
}

export interface ShareLinksState {
  readonly list: ScreenState<readonly PublicLinkSummary[]>;
  /** A change on its way: the buttons wait for it. */
  readonly busy: boolean;
  /** Why the last change failed. */
  readonly error: ApiFailure | undefined;
  /** The link created last, until hidden. */
  readonly revealed: RevealedLink | undefined;
}

export interface ShareLinksStore {
  readonly getState: () => ShareLinksState;
  readonly getInitialState: () => ShareLinksState;
  readonly subscribe: (
    listener: (state: ShareLinksState, previous: ShareLinksState) => void,
  ) => () => void;
  /** Loads the list (at start, and from "Try again"). */
  readonly refresh: () => Promise<void>;
  /** Creates a link, reveals it once, then reloads the list. True when it was created. */
  readonly create: (request: CreatePublicLinkRequest) => Promise<boolean>;
  /** Revokes a link, then reloads the list. True when it was revoked. */
  readonly revoke: (id: PublicLinkId) => Promise<boolean>;
  readonly dismissRevealed: () => void;
  readonly dismissError: () => void;
}

export interface ShareLinksOptions {
  readonly api: PublicLinksApi;
  readonly workbookId: WorkbookId;
  /** A new Idempotency-Key for each link created. */
  readonly newKey: () => IdempotencyKey;
}

export const createShareLinksStore = ({
  api,
  workbookId,
  newKey,
}: ShareLinksOptions): ShareLinksStore => {
  const state = createStore<ShareLinksState>()(() => ({
    list: { status: 'loading' },
    busy: false,
    error: undefined,
    revealed: undefined,
  }));
  /**
   * The key of a create that got no answer: trying again reuses it, so the server does not make
   * a second link; it answers that the first one cannot be shown again (revoke it instead).
   */
  let unanswered: { readonly key: IdempotencyKey; readonly body: string } | undefined;

  const refresh = async () => {
    state.setState({ list: { status: 'loading' } });
    const result = await api.list(workbookId);
    state.setState({
      list: result.ok
        ? { status: 'ready', data: result.data.links }
        : { status: 'error', error: result.error },
    });
  };

  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,
    refresh,
    create: async (request) => {
      state.setState({ busy: true, error: undefined, revealed: undefined });
      const body = JSON.stringify(request);
      const key = unanswered?.body === body ? unanswered.key : newKey();
      const result = await api.create(workbookId, request, key);
      unanswered = !result.ok && result.status === 0 ? { key, body } : undefined;
      if (!result.ok) {
        state.setState({ busy: false, error: result.error });
        return false;
      }
      state.setState({
        busy: false,
        revealed: { id: result.data.link.id, url: result.data.url },
      });
      await refresh();
      return true;
    },
    revoke: async (id) => {
      state.setState({ busy: true, error: undefined });
      const result = await api.revoke(workbookId, id);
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
