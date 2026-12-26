import { NotificationId, NotificationSummary } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '../api/client.js';
import type { NotificationsApi } from '../api/notifications.js';
import { apiError, failed, ok } from '../session/testing.js';
import { createNotificationCenter } from './notification-center.js';

const NOTE = NotificationSummary.parse({
  id: 'n_1',
  workbookId: 'wb_1',
  cellId: 'order-total-1',
  message: 'Stock is low',
  email: false,
  createdAt: '2026-12-26T10:00:00Z',
  readAt: null,
});
const SETTINGS = { enabled: true, locale: 'en', addressConfirmed: true, paused: false } as const;
const NOT_FOUND = apiError('NOT_FOUND', 'errors.notification.notFound');

/** A fake API: lists answer in turn (the last one repeats); every call is recorded. */
const fakeApi = (lists: ApiResult<{ notifications: NotificationSummary[]; unread: number }>[]) => {
  const calls: string[] = [];
  let next = 0;
  const api: NotificationsApi = {
    list: () => {
      calls.push('list');
      const answer = lists[Math.min(next, lists.length - 1)];
      next += 1;
      return Promise.resolve(answer ?? failed(NOT_FOUND));
    },
    markRead: (id) => {
      calls.push(`read ${id}`);
      return Promise.resolve(
        id === NOTE.id ? ok({ id, read: true as const }) : failed(NOT_FOUND, 404),
      );
    },
    markAllRead: () => {
      calls.push('read-all');
      return Promise.resolve(ok({ read: 1 }));
    },
    emailSettings: () => {
      calls.push('settings');
      return Promise.resolve(ok(SETTINGS));
    },
    updateEmailSettings: (settings) => {
      calls.push(`save ${String(settings.enabled)} ${settings.locale}`);
      return Promise.resolve(ok({ ...SETTINGS, ...settings }));
    },
  };
  return { api, calls };
};

/** Timers the test runs by hand. */
const manualTimers = () => {
  const pending: { run: () => void; millis: number }[] = [];
  return {
    pending,
    timers: {
      setTimeout: (run: () => void, millis: number) => {
        pending.push({ run, millis });
        return pending.length;
      },
      clearTimeout: () => {
        pending.length = 0;
      },
    },
  };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the notification center', () => {
  it('loads the list and the unread count, and polls it', async () => {
    const { api, calls } = fakeApi([ok({ notifications: [NOTE], unread: 1 })]);
    const { timers, pending } = manualTimers();
    const store = createNotificationCenter({ api, timers, pollMillis: 5000 });
    const stop = store.start();
    await flush();
    expect(store.getState()).toMatchObject({
      list: { status: 'ready', data: [NOTE] },
      unread: 1,
    });
    expect(pending.map((p) => p.millis)).toEqual([5000]);
    pending[0]?.run();
    await flush();
    expect(calls).toEqual(['list', 'list']);
    stop();
    expect(pending).toEqual([]);
  });

  it('keeps the list it has when a poll fails, and shows an error when it has none', async () => {
    const kept = fakeApi([ok({ notifications: [NOTE], unread: 1 }), failed(NOT_FOUND)]);
    const store = createNotificationCenter({ api: kept.api, timers: manualTimers().timers });
    await store.refresh();
    await store.refresh();
    expect(store.getState().list).toEqual({ status: 'ready', data: [NOTE] });

    const none = fakeApi([failed(NOT_FOUND)]);
    const empty = createNotificationCenter({ api: none.api, timers: manualTimers().timers });
    await empty.refresh();
    expect(empty.getState().list).toEqual({ status: 'error', error: NOT_FOUND });
  });

  it('marks read, then reloads; a failure is kept until dismissed', async () => {
    const { api, calls } = fakeApi([ok({ notifications: [], unread: 0 })]);
    const store = createNotificationCenter({ api, timers: manualTimers().timers });
    await store.markRead(NOTE.id);
    await store.markAllRead();
    expect(calls).toEqual(['read n_1', 'list', 'read-all', 'list']);
    await store.markRead(NotificationId.parse('n_gone'));
    expect(store.getState()).toMatchObject({ busy: false, error: NOT_FOUND });
    store.dismissError();
    expect(store.getState().error).toBeUndefined();
  });

  it('loads and saves the email settings', async () => {
    const { api, calls } = fakeApi([ok({ notifications: [], unread: 0 })]);
    const store = createNotificationCenter({ api, timers: manualTimers().timers });
    await store.loadSettings();
    expect(store.getState().settings).toEqual({ status: 'ready', data: SETTINGS });
    await store.saveSettings(false, 'es');
    expect(calls).toEqual(['settings', 'save false es']);
    expect(store.getState().settings).toEqual({
      status: 'ready',
      data: { ...SETTINGS, enabled: false, locale: 'es' },
    });
  });
});
