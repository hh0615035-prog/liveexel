import { createContext, useContext, type ReactNode } from 'react';
import { useStore } from 'zustand';
import type { AiApi } from '../api/ai.js';
import type { DraftsApi } from '../api/drafts.js';
import type { HistoryApi } from '../api/history.js';
import type { MembersApi } from '../api/members.js';
import type { NotificationsApi } from '../api/notifications.js';
import type { ProxyApi } from '../api/proxy.js';
import type { PublicLinksApi } from '../api/public-links.js';
import type { SecretsApi } from '../api/secrets.js';
import type { WebhooksApi } from '../api/webhooks.js';
import type { WorkbooksApi } from '../api/workbooks.js';
import { CHECKING, type SessionState, type SessionStore } from './session-store.js';

/** Sign-in as the app uses it: the session store and how the login page can sign in. */
export interface SessionSetup {
  readonly store: SessionStore;
  /** The API's single sign-on start (GET /auth/login), followed as a plain link. */
  readonly loginUrl: string;
  /** Offers the development login (development builds only). */
  readonly devLogin: boolean;
  /** The API's workbook routes, with the session's CSRF token. Absent: no server workbooks. */
  readonly workbooks?: WorkbooksApi | undefined;
  /** The API's secret routes, with the session's CSRF token. Absent with `workbooks`. */
  readonly secrets?: SecretsApi | undefined;
  /** The API's proxy test route (the httpGet block form). Absent with `workbooks`. */
  readonly proxy?: ProxyApi | undefined;
  /** The API's webhook routes of live cells (P37). Absent with `workbooks`. */
  readonly webhooks?: WebhooksApi | undefined;
  /** The member's notifications and email settings (P38): the bell menu. Absent: no bell. */
  readonly notifications?: NotificationsApi | undefined;
  /** The workspace's members and invitations (P39): the members screen. Absent with `workbooks`. */
  readonly members?: MembersApi | undefined;
  /** A workbook's public view links (P40): the Share dialog. Absent with `workbooks`. */
  readonly publicLinks?: PublicLinksApi | undefined;
  /** A member's drafts and an admin's review of submitted drafts (P43). Absent with `workbooks`. */
  readonly drafts?: DraftsApi | undefined;
  /** Snapshots, rollback, the change history and cells' past values (P44). Absent with `workbooks`. */
  readonly history?: HistoryApi | undefined;
  /** Schema generation by the AI assistant (P46): the schema editor's AI panel. Absent with `workbooks`. */
  readonly ai?: AiApi | undefined;
}

const SessionContext = createContext<SessionSetup | undefined>(undefined);

/** Makes sign-in available to the components inside. */
export function SessionProvider({
  setup,
  children,
}: {
  readonly setup: SessionSetup;
  readonly children: ReactNode;
}) {
  return <SessionContext.Provider value={setup}>{children}</SessionContext.Provider>;
}

/** Sign-in, or undefined when the app runs without an API (no sign-in at all). */
export const useOptionalSession = (): SessionSetup | undefined => useContext(SessionContext);

type ReadableSessionStore = Pick<SessionStore, 'getState' | 'getInitialState' | 'subscribe'>;

/** Read when there is no session store, so the hooks run in the same order either way. */
const NO_STORE: ReadableSessionStore = {
  getState: () => CHECKING,
  getInitialState: () => CHECKING,
  subscribe: () => () => undefined,
};

/** The session state, or undefined without sign-in; re-renders when it changes. */
export const useSessionState = (): SessionState | undefined => {
  const store: ReadableSessionStore | undefined = useOptionalSession()?.store;
  const state = useStore(store ?? NO_STORE);
  return store === undefined ? undefined : state;
};
