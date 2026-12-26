import {
  createEmailUnsubscribeRepository,
  createNotificationRepository,
  type Database,
  type EmailUnsubscribeRepository,
  type NotificationRepository,
} from '@livetables/server-core';

/**
 * Everything the notification routes need from the database (P38): the member's own in-app
 * notifications and email settings, and one-click unsubscribe by the SHA-256 of an email's
 * token. Notifications are created by the worker only. Tests use an in-memory stand-in with the
 * same rules.
 */
export type NotificationStore = Pick<
  NotificationRepository,
  | 'listNotifications'
  | 'markNotificationRead'
  | 'markAllNotificationsRead'
  | 'getEmailSettings'
  | 'setEmailSettings'
> &
  Pick<EmailUnsubscribeRepository, 'unsubscribeEmail'>;

export const createPostgresNotificationStore = (db: Database): NotificationStore => {
  const notifications = createNotificationRepository(db);
  const unsubscribe = createEmailUnsubscribeRepository(db);
  return {
    listNotifications: notifications.listNotifications,
    markNotificationRead: notifications.markNotificationRead,
    markAllNotificationsRead: notifications.markAllNotificationsRead,
    getEmailSettings: notifications.getEmailSettings,
    setEmailSettings: notifications.setEmailSettings,
    unsubscribeEmail: unsubscribe.unsubscribeEmail,
  };
};
