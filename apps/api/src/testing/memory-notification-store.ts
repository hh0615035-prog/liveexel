// Test support only (excluded from the build): an in-memory NotificationStore with the same rules
// as the server-core repositories (a member sees and reads only their own notifications in the
// session's workspace; unsubscribing by token turns off that member's emails of that workspace),
// which packages/server-core/src/db.integration.test.ts checks against PostgreSQL. Membership
// and blocking are left to the session guard here. Tests add notifications and tokens directly,
// as the worker would.
import {
  NotificationId,
  maxNotificationsListed,
  type CellId,
  type EmailLocale,
  type WorkbookId,
} from '@livetables/contracts';
import type { Actor, EmailSettings, NotificationInfo } from '@livetables/server-core';
import type { NotificationStore } from '../notifications/store.js';

interface Stored {
  readonly workspaceId: string;
  readonly userId: string;
  info: NotificationInfo;
}

const memberKey = (workspaceId: string, userId: string) => `${workspaceId}\u0000${userId}`;

export const createMemoryNotificationStore = (now: () => number) => {
  const notifications: Stored[] = [];
  /** Members who turned emails off, by workspace and user. */
  const optedOut = new Set<string>();
  const locales = new Map<string, EmailLocale>();
  const confirmed = new Set<string>();
  const paused = new Set<string>();
  /** Unsubscribe token hashes: the member each email went to. */
  const tokens = new Map<string, { workspaceId: string; userId: string }>();
  let ids = 0;

  const own = (actor: Actor) =>
    notifications.filter((n) => n.workspaceId === actor.workspaceId && n.userId === actor.userId);

  const settingsOf = (actor: Actor): EmailSettings => ({
    enabled: !optedOut.has(memberKey(actor.workspaceId, actor.userId)),
    locale: locales.get(actor.userId) ?? 'en',
    addressConfirmed: confirmed.has(actor.userId),
    paused: paused.has(actor.workspaceId),
  });

  const store: NotificationStore = {
    listNotifications: (actor, limit = maxNotificationsListed) => {
      const mine = own(actor).sort(
        (a, b) =>
          b.info.createdAt.getTime() - a.info.createdAt.getTime() ||
          b.info.id.localeCompare(a.info.id),
      );
      return Promise.resolve({
        notifications: mine.slice(0, Math.min(limit, maxNotificationsListed)).map((n) => n.info),
        unread: mine.filter((n) => n.info.readAt === null).length,
      });
    },
    markNotificationRead: (actor, id) => {
      const found = own(actor).find((n) => n.info.id === id);
      if (found === undefined) return Promise.resolve({ status: 'not_found' });
      found.info = { ...found.info, readAt: found.info.readAt ?? new Date(now()) };
      return Promise.resolve({ status: 'read' });
    },
    markAllNotificationsRead: (actor) => {
      const unread = own(actor).filter((n) => n.info.readAt === null);
      for (const n of unread) n.info = { ...n.info, readAt: new Date(now()) };
      return Promise.resolve(unread.length);
    },
    getEmailSettings: (actor) => Promise.resolve(settingsOf(actor)),
    setEmailSettings: (actor, settings) => {
      const key = memberKey(actor.workspaceId, actor.userId);
      if (settings.enabled) optedOut.delete(key);
      else optedOut.add(key);
      locales.set(actor.userId, settings.locale);
      return Promise.resolve(settingsOf(actor));
    },
    unsubscribeEmail: (tokenHash) => {
      const member = tokens.get(tokenHash);
      if (member === undefined) return Promise.resolve({ status: 'not_found' });
      optedOut.add(memberKey(member.workspaceId, member.userId));
      return Promise.resolve({ status: 'unsubscribed' });
    },
  };

  return {
    store,
    /** Adds a notification for `actor`, as the worker would. */
    add: (
      actor: Pick<Actor, 'workspaceId' | 'userId'>,
      workbookId: WorkbookId,
      cellId: CellId,
      message: string,
    ): NotificationInfo => {
      ids += 1;
      const info: NotificationInfo = {
        id: NotificationId.parse(`n-${String(ids)}`),
        workbookId,
        cellId,
        message,
        email: false,
        createdAt: new Date(now() + ids),
        readAt: null,
      };
      notifications.push({ workspaceId: actor.workspaceId, userId: actor.userId, info });
      return info;
    },
    /** Records that an email with this unsubscribe token hash went to `actor`. */
    addToken: (tokenHash: string, actor: Pick<Actor, 'workspaceId' | 'userId'>) => {
      tokens.set(tokenHash, { workspaceId: actor.workspaceId, userId: actor.userId });
    },
    confirm: (userId: string) => confirmed.add(userId),
    pause: (workspaceId: string) => paused.add(workspaceId),
  };
};
