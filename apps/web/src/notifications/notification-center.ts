// The bell menu's data (P38), as a Zustand store: the signed-in member's newest notifications,
// the unread count (polled every notificationPollMillis while the app is open), marking them
// read, and the member's email settings for this workspace. Notifications are made by the
// worker; the web app only shows and reads them.
import {
  notificationPollMillis,
  type EmailLocale,
  type NotificationEmailSettings,
  type NotificationId,
  type NotificationSummary,
} from '@livetables/contracts';
import { createStore } from 'zustand/vanilla';
import type { ApiFailure } from '../api/failure.js';
import type { NotificationsApi } from '../api/notifications.js';
import type { ScreenState } from '../ui/states.js';
import type { SyncTimers } from '../workbook/sync.js';

export interface NotificationCenterState {
  readonly list: ScreenState<readonly NotificationSummary[]>;
  /** Unread notifications in all (the list shows only the newest). */
  readonly unread: number;
  readonly settings: ScreenState<NotificationEmailSettings>;
  /** A change on its way: the controls wait for it. */
  readonly busy: boolean;
  /** Why the last change failed. */
  readonly error: ApiFailure | undefined;
}

export interface NotificationCenterStore {
  readonly getState: () => NotificationCenterState;
  readonly getInitialState: () => NotificationCenterState;
  readonly subscribe: (
    listener: (state: NotificationCenterState, previous: NotificationCenterState) => void,
  ) => () => void;
  /** Loads the list again; a failed reload keeps the list it has. */
  readonly refresh: () => Promise<void>;
  readonly markRead: (id: NotificationId) => Promise<void>;
  readonly markAllRead: () => Promise<void>;
  readonly loadSettings: () => Promise<void>;
  readonly saveSettings: (enabled: boolean, locale: EmailLocale) => Promise<void>;
  readonly dismissError: () => void;
  /** Loads now and every `pollMillis`; returns the stop function. */
  readonly start: () => () => void;
}

export interface NotificationCenterOptions {
  readonly api: NotificationsApi;
  readonly timers: SyncTimers;
  /** notificationPollMillis by default. */
  readonly pollMillis?: number;
}

export const createNotificationCenter = ({
  api,
  timers,
  pollMillis = notificationPollMillis,
}: NotificationCenterOptions): NotificationCenterStore => {
  const state = createStore<NotificationCenterState>()(() => ({
    list: { status: 'loading' },
    unread: 0,
    settings: { status: 'loading' },
    busy: false,
    error: undefined,
  }));

  const refresh = async () => {
    const result = await api.list();
    if (result.ok) {
      state.setState({
        list: { status: 'ready', data: result.data.notifications },
        unread: result.data.unread,
      });
    } else if (state.getState().list.status !== 'ready') {
      state.setState({ list: { status: 'error', error: result.error } });
    }
  };

  /** Runs a change; on failure keeps its error for the menu to show. */
  const change = async (work: () => Promise<{ ok: boolean; error?: ApiFailure }>) => {
    state.setState({ busy: true, error: undefined });
    const result = await work();
    state.setState({ busy: false, ...(result.ok ? {} : { error: result.error }) });
    return result.ok;
  };

  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,
    refresh,
    markRead: async (id) => {
      if (await change(() => api.markRead(id))) await refresh();
    },
    markAllRead: async () => {
      if (await change(() => api.markAllRead())) await refresh();
    },
    loadSettings: async () => {
      state.setState({ settings: { status: 'loading' } });
      const result = await api.emailSettings();
      state.setState({
        settings: result.ok
          ? { status: 'ready', data: result.data }
          : { status: 'error', error: result.error },
      });
    },
    saveSettings: async (enabled, locale) => {
      state.setState({ busy: true, error: undefined });
      const result = await api.updateEmailSettings({ enabled, locale });
      state.setState(
        result.ok
          ? { busy: false, settings: { status: 'ready', data: result.data } }
          : { busy: false, error: result.error },
      );
    },
    dismissError: () => {
      state.setState({ error: undefined });
    },
    start: () => {
      let stopped = false;
      let handle: unknown;
      const tick = () => {
        void refresh().finally(() => {
          if (!stopped) handle = timers.setTimeout(tick, pollMillis);
        });
      };
      tick();
      return () => {
        stopped = true;
        timers.clearTimeout(handle);
      };
    },
  };
};
