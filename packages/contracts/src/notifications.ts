// Notifications (P38). A notify block only asks for a notification; the worker creates it: an
// in-app notification for each recipient (shown in the web app's bell menu), and for the email
// channel also an email through the transactional provider, only to the confirmed address of a
// workspace member. Messages are user text: at most maxNotifyMessageLength characters, and an
// email is not sent when its message links anywhere but the app.
import { z } from 'zod';
import { CellId, NotificationId, WorkbookId } from './ids.js';
import { maxNotifyMessageLength } from './limits.js';
import { UtcDateTime } from './values.js';

/** The languages of the fixed email templates. */
export const EMAIL_LOCALES = ['en', 'ru', 'es'] as const;
export const EmailLocale = z.enum(EMAIL_LOCALES);
export type EmailLocale = z.infer<typeof EmailLocale>;

/** One in-app notification of the signed-in member. */
export const NotificationSummary = z
  .object({
    id: NotificationId,
    workbookId: WorkbookId,
    cellId: CellId,
    /** The notify block's message (user text, shown as plain text). */
    message: z.string().min(1).max(maxNotifyMessageLength),
    /** Also sent by email (when the member gets emails). */
    email: z.boolean(),
    createdAt: UtcDateTime,
    /** When the member read it; null while unread. */
    readAt: UtcDateTime.nullable(),
  })
  .strict();
export type NotificationSummary = z.infer<typeof NotificationSummary>;

/** Data of `GET /notifications`: the newest notifications and how many are unread in all. */
export const NotificationList = z
  .object({
    notifications: z.array(NotificationSummary),
    unread: z.int().min(0),
  })
  .strict();
export type NotificationList = z.infer<typeof NotificationList>;

/** Data of `POST /notifications/:id/read`. */
export const ReadNotification = z.object({ id: NotificationId, read: z.literal(true) }).strict();
export type ReadNotification = z.infer<typeof ReadNotification>;

/** Data of `POST /notifications/read-all`: how many were unread. */
export const ReadAllNotifications = z.object({ read: z.int().min(0) }).strict();
export type ReadAllNotifications = z.infer<typeof ReadAllNotifications>;

/** Data of `GET` and `PUT /notifications/email`: the member's email settings in this workspace. */
export const NotificationEmailSettings = z
  .object({
    /** The member wants emails from this workspace (unsubscribing turns this off). */
    enabled: z.boolean(),
    /** Language of the emails. */
    locale: EmailLocale,
    /** The identity provider confirmed the member's email address: only then emails go out. */
    addressConfirmed: z.boolean(),
    /** The workspace's emails are paused (too many bounces or complaints). */
    paused: z.boolean(),
  })
  .strict();
export type NotificationEmailSettings = z.infer<typeof NotificationEmailSettings>;

/** Body of `PUT /notifications/email`. */
export const UpdateNotificationEmailRequest = z
  .object({ enabled: z.boolean(), locale: EmailLocale })
  .strict();
export type UpdateNotificationEmailRequest = z.infer<typeof UpdateNotificationEmailRequest>;

/**
 * An unsubscribe token as it appears in an email's List-Unsubscribe URL: 32 random bytes,
 * base64url. The database keeps only its SHA-256.
 */
export const UnsubscribeToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export type UnsubscribeToken = z.infer<typeof UnsubscribeToken>;

/** The API path an email's List-Unsubscribe header points to (one-click, RFC 8058). */
export const emailUnsubscribePath = (token: UnsubscribeToken): string =>
  `/email/unsubscribe/${token}`;

/** Data of `POST /email/unsubscribe/:token`. */
export const EmailUnsubscribed = z.object({ unsubscribed: z.literal(true) }).strict();
export type EmailUnsubscribed = z.infer<typeof EmailUnsubscribed>;

const BOUNDARY = String.raw`(?<![\p{L}\p{N}_.-])`;
const LABEL = String.raw`[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?`;

/**
 * What an email program could turn into a link: a URL with a scheme, a `www.` address, or a
 * domain name (with an optional port and path), including those of email addresses.
 */
const LINK_LIKE = new RegExp(
  String.raw`${BOUNDARY}(?:[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+|www\.[^\s<>"']+|(?:${LABEL}\.)+\p{L}{2,24}(?::[0-9]{1,5})?(?:\/[^\s<>"']*)?)`,
  'giu',
);

/** Scheme and authority (user info, host, port) of an absolute URL. */
const ABSOLUTE = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/i;

/** The scheme and lowercase authority of `url`, or null when it is not absolute. */
const originOf = (url: string): { readonly scheme: string; readonly authority: string } | null => {
  const match = ABSOLUTE.exec(url);
  return match === null
    ? null
    : { scheme: (match[1] ?? '').toLowerCase(), authority: (match[2] ?? '').toLowerCase() };
};

/** Whether `candidate` (as found by LINK_LIKE) points to the app with origin `app`. */
const pointsToApp = (
  candidate: string,
  app: { readonly scheme: string; readonly authority: string },
): boolean => {
  const absolute = originOf(candidate);
  const scheme = absolute?.scheme ?? app.scheme;
  const authority = absolute?.authority ?? (/^[^/?#]*/.exec(candidate)?.[0] ?? '').toLowerCase();
  // User info ("app.example.com@evil.net") hides the real host: never the app.
  return scheme === app.scheme && !authority.includes('@') && authority === app.authority;
};

/**
 * The links in `text` that do not point to the app at `appUrl` (PUBLIC_APP_URL): URLs, `www.`
 * addresses and bare domain names, which email programs turn into links. Empty: the text may go
 * into an email. Errs on the side of finding a link (a file name like "report.pdf" counts).
 */
export const foreignLinksIn = (text: string, appUrl: string): string[] => {
  const app = originOf(appUrl);
  const links = [...text.matchAll(LINK_LIKE)].map((match) => match[0]);
  return app === null ? links : links.filter((candidate) => !pointsToApp(candidate, app));
};
