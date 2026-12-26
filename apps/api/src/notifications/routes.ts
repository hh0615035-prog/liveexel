import {
  NotificationId,
  UnsubscribeToken,
  UpdateNotificationEmailRequest,
  type EmailUnsubscribed,
  type NotificationEmailSettings,
  type NotificationList,
  type NotificationSummary,
  type ReadAllNotifications,
  type ReadNotification,
} from '@livetables/contracts';
import { ANY_ROLE, type EmailSettings, type NotificationInfo } from '@livetables/server-core';
import type { Hono } from 'hono';
import type { AppEnv } from '../app-env.js';
import { sha256Hex } from '../auth/crypto.js';
import type { Guards } from '../auth/guards.js';
import { hasIdempotencyKey, readJsonBody } from '../request-body.js';
import { errorResponse, successResponse } from '../respond.js';
import type { NotificationStore } from './store.js';

export interface NotificationRouteDeps {
  readonly store: NotificationStore;
  readonly guards: Guards;
}

export const notificationSummaryOf = (info: NotificationInfo): NotificationSummary => ({
  id: info.id,
  workbookId: info.workbookId,
  cellId: info.cellId,
  message: info.message,
  email: info.email,
  createdAt: info.createdAt.toISOString(),
  readAt: info.readAt === null ? null : info.readAt.toISOString(),
});

const settingsOf = (settings: EmailSettings): NotificationEmailSettings => ({
  enabled: settings.enabled,
  locale: settings.locale,
  addressConfirmed: settings.addressConfirmed,
  paused: settings.paused,
});

/**
 * Notifications (P38). The worker creates them; here a member (any role) sees and reads only
 * their own, in the session's workspace:
 * - GET /notifications: the newest maxNotificationsListed and the unread count (the bell menu);
 * - POST /notifications/:id/read and POST /notifications/read-all (Idempotency-Key required;
 *   both are naturally idempotent);
 * - GET and PUT /notifications/email: the member's emails of this workspace on or off, and the
 *   language of the user's emails (Idempotency-Key required on PUT);
 * - POST /email/unsubscribe/:token: one-click unsubscribe (RFC 8058) from an email's
 *   List-Unsubscribe header. Mail programs call it without a session, a CSRF token or an
 *   Idempotency-Key (doing it again changes nothing), so it is exempt from CSRF: the random
 *   token (only its SHA-256 is stored) identifies the member, and it can only turn emails off.
 */
export const registerNotificationRoutes = (app: Hono<AppEnv>, deps: NotificationRouteDeps) => {
  const { store, guards } = deps;

  app.get('/notifications', guards.requireRole(ANY_ROLE), async (c) => {
    const page = await store.listNotifications(c.get('actor'));
    const data: NotificationList = {
      notifications: page.notifications.map(notificationSummaryOf),
      unread: page.unread,
    };
    return successResponse(c, data);
  });

  app.post('/notifications/read-all', guards.requireRole(ANY_ROLE), async (c) => {
    if (!hasIdempotencyKey(c)) {
      return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
    }
    const data: ReadAllNotifications = {
      read: await store.markAllNotificationsRead(c.get('actor')),
    };
    return successResponse(c, data);
  });

  app.post('/notifications/:id/read', guards.requireRole(ANY_ROLE), async (c) => {
    if (!hasIdempotencyKey(c)) {
      return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
    }
    const id = NotificationId.safeParse(c.req.param('id'));
    if (!id.success) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const result = await store.markNotificationRead(c.get('actor'), id.data);
    if (result.status === 'not_found') {
      return errorResponse(c, 'NOT_FOUND', 'errors.notification.notFound');
    }
    const data: ReadNotification = { id: id.data, read: true };
    return successResponse(c, data);
  });

  app.get('/notifications/email', guards.requireRole(ANY_ROLE), async (c) => {
    const settings = await store.getEmailSettings(c.get('actor'));
    if (settings === null) return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
    return successResponse(c, settingsOf(settings));
  });

  app.put('/notifications/email', guards.requireRole(ANY_ROLE), async (c) => {
    if (!hasIdempotencyKey(c)) {
      return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
    }
    const body = await readJsonBody(c, UpdateNotificationEmailRequest);
    if (body === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const settings = await store.setEmailSettings(c.get('actor'), body);
    if (settings === null) return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
    return successResponse(c, settingsOf(settings));
  });

  app.post('/email/unsubscribe/:token', guards.allowAnonymous(), async (c) => {
    const token = UnsubscribeToken.safeParse(c.req.param('token'));
    if (!token.success) return errorResponse(c, 'NOT_FOUND', 'errors.email.unsubscribeNotFound');
    const result = await store.unsubscribeEmail(sha256Hex(token.data));
    if (result.status === 'not_found') {
      return errorResponse(c, 'NOT_FOUND', 'errors.email.unsubscribeNotFound');
    }
    const data: EmailUnsubscribed = { unsubscribed: true };
    return successResponse(c, data);
  });
};
