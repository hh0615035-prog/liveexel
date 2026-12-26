// The API's notification routes (apps/api/src/notifications/routes.ts, P38), typed by the
// contracts schemas: the signed-in member's own notifications in the session's workspace, their
// read state, and the member's email settings. The worker creates notifications and sends
// emails; the web app only shows and reads them.
import {
  NotificationEmailSettings,
  NotificationList,
  ReadAllNotifications,
  ReadNotification,
  type NotificationId,
  type UpdateNotificationEmailRequest,
} from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

export interface NotificationsApi {
  /** The newest notifications and how many are unread. */
  readonly list: () => Promise<ApiResult<NotificationList>>;
  readonly markRead: (id: NotificationId) => Promise<ApiResult<ReadNotification>>;
  readonly markAllRead: () => Promise<ApiResult<ReadAllNotifications>>;
  readonly emailSettings: () => Promise<ApiResult<NotificationEmailSettings>>;
  readonly updateEmailSettings: (
    settings: UpdateNotificationEmailRequest,
  ) => Promise<ApiResult<NotificationEmailSettings>>;
}

export const notificationsApi = (client: ApiClient): NotificationsApi => ({
  list: () => client.get('/notifications', NotificationList),
  markRead: (id) =>
    client.mutate('POST', `/notifications/${encodeURIComponent(id)}/read`, ReadNotification),
  markAllRead: () => client.mutate('POST', '/notifications/read-all', ReadAllNotifications),
  emailSettings: () => client.get('/notifications/email', NotificationEmailSettings),
  updateEmailSettings: (settings) =>
    client.mutate('PUT', '/notifications/email', NotificationEmailSettings, { body: settings }),
});
