// Public view links (P40). An admin makes a link to one workbook or one table of it; anyone with
// the link sees its values and styles, read only, without signing in. The link carries a random
// token in its fragment (never sent to a server by the browser, so it stays out of access logs
// and Referer headers); the database keeps only its SHA-256. A public view never carries
// schemas, cell settings, secretRefs, errors or logs, or anything about members. Visitors can
// report a link; after abuseReportsToDisableLink reports from different visitors it is disabled.
import { z } from 'zod';
import { PublicLinkId, TableId, WorkbookId } from './ids.js';
import { maxAbuseReportDetailsLength, maxPublicLinkExpiryDays } from './limits.js';
import { UtcDateTime } from './values.js';
import { Cell, DisplayName, Table } from './workbook.js';

/** A public link token: 32 random bytes, base64url (43 characters). */
export const PublicLinkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export type PublicLinkToken = z.infer<typeof PublicLinkToken>;

/** The web app's path of a public view; the token follows in the fragment. */
export const PUBLIC_VIEW_PATH = '/view';

/** The link to share: `<app>/view#<token>`. */
export const publicViewLink = (appUrl: string, token: PublicLinkToken): string =>
  `${appUrl.replace(/\/+$/, '')}${PUBLIC_VIEW_PATH}#${token}`;

/** The token in a link's fragment (`location.hash`, with or without "#"), or null. */
export const publicLinkTokenOf = (fragment: string): PublicLinkToken | null => {
  const parsed = PublicLinkToken.safeParse(fragment.startsWith('#') ? fragment.slice(1) : fragment);
  return parsed.success ? parsed.data : null;
};

/** The API path of a public view (`GET`), and of its abuse reports with `/reports` (`POST`). */
export const publicViewPath = (token: PublicLinkToken): string => `/public/${token}`;

/**
 * The value of the `X-Robots-Tag` header of every public API answer, and of the robots meta tag
 * of the public page: search engines must not list, follow or keep public views.
 */
export const PUBLIC_ROBOTS = 'noindex, nofollow, noarchive';

/**
 * Body of `POST /workbooks/:id/public-links` (admins only). `tableId` null: the whole workbook.
 * `expiresAt` null: until revoked; otherwise later than now and at most maxPublicLinkExpiryDays
 * ahead.
 */
export const CreatePublicLinkRequest = z
  .object({ tableId: TableId.nullable(), expiresAt: UtcDateTime.nullable() })
  .strict();
export type CreatePublicLinkRequest = z.infer<typeof CreatePublicLinkRequest>;

const MS_PER_DAY = 86_400_000;

/** Why an expiry time cannot be used at `now` (epoch milliseconds), or null when it can. */
export const publicLinkExpiryProblem = (
  expiresAt: UtcDateTime,
  now: number,
): 'past' | 'tooLate' | null => {
  const at = Date.parse(expiresAt);
  if (at <= now) return 'past';
  return at > now + maxPublicLinkExpiryDays * MS_PER_DAY ? 'tooLate' : null;
};

/**
 * A link that is not revoked: it works (`active`), its time is over (`expired`), or abuse
 * reports disabled it (`disabled`). Expired and disabled links answer like unknown ones.
 */
export const PublicLinkStatus = z.enum(['active', 'expired', 'disabled']);
export type PublicLinkStatus = z.infer<typeof PublicLinkStatus>;

/** What members may know about a public link: never its token. */
export const PublicLinkSummary = z
  .object({
    id: PublicLinkId,
    workbookId: WorkbookId,
    /** Null: the whole workbook. */
    tableId: TableId.nullable(),
    createdAt: UtcDateTime,
    /** Null: until revoked. */
    expiresAt: UtcDateTime.nullable(),
    status: PublicLinkStatus,
    /** Abuse reports received (one per visitor). */
    reports: z.int().min(0),
  })
  .strict();
export type PublicLinkSummary = z.infer<typeof PublicLinkSummary>;

/** Data of `GET /workbooks/:id/public-links`: the links not revoked, newest first. */
export const PublicLinkList = z.object({ links: z.array(PublicLinkSummary) }).strict();
export type PublicLinkList = z.infer<typeof PublicLinkList>;

/**
 * Data of `POST /workbooks/:id/public-links`: the only answer that carries the link (with its
 * token). It cannot be shown again.
 */
export const CreatedPublicLink = z
  .object({ link: PublicLinkSummary, url: z.url({ protocol: /^https?$/ }) })
  .strict();
export type CreatedPublicLink = z.infer<typeof CreatedPublicLink>;

/** Data of `DELETE /workbooks/:id/public-links/:linkId`. */
export const RevokedPublicLink = z.object({ id: PublicLinkId, revoked: z.literal(true) }).strict();
export type RevokedPublicLink = z.infer<typeof RevokedPublicLink>;

/** A cell of a public view: its value and style only (no schema, no settings). */
export const PublicCell = Cell.pick({
  id: true,
  rowId: true,
  columnId: true,
  value: true,
  style: true,
});
export type PublicCell = z.infer<typeof PublicCell>;

/** A table of a public view: its layout and its cells' values and styles. */
export const PublicTable = Table.omit({ cells: true }).extend({ cells: z.array(PublicCell) });
export type PublicTable = z.infer<typeof PublicTable>;

/**
 * Data of `GET /public/:token`: the workbook's name and the tables the link shows (one for a
 * table link), with the values the server computed and the styles cells show (their own style
 * with the styles their effects set over it).
 */
export const PublicView = z.object({ name: DisplayName, tables: z.array(PublicTable) }).strict();
export type PublicView = z.infer<typeof PublicView>;

/** Why a visitor reports a public view. */
export const AbuseReportReason = z.enum(['scam', 'spam', 'illegal', 'personalData', 'other']);
export type AbuseReportReason = z.infer<typeof AbuseReportReason>;

/** Body of `POST /public/:token/reports`. `details` is optional free text. */
export const AbuseReportRequest = z
  .object({
    reason: AbuseReportReason,
    details: z.string().trim().max(maxAbuseReportDetailsLength),
  })
  .strict();
export type AbuseReportRequest = z.infer<typeof AbuseReportRequest>;

/**
 * Data of `POST /public/:token/reports`: the report was received. The same visitor reporting
 * again changes nothing; the answer never says how many reports a link has.
 */
export const AbuseReportReceipt = z.object({ received: z.literal(true) }).strict();
export type AbuseReportReceipt = z.infer<typeof AbuseReportReceipt>;
