// Incoming webhooks (P37, behind FEATURE_WEBHOOKS). A cell gets one or more webhook tokens; a
// POST to `/hooks/<token>` asks the worker to run the cell (when the cell allows webhook runs).
// The token is shown once, as part of the URL, together with a signing key: the sender signs the
// raw body with HMAC-SHA256 under that key. The server stores only a hash of the token and
// derives the signing key from it, so neither can be read back from the database.
import { z } from 'zod';
import { CellId, TableId, WebhookId, WorkbookId } from './ids.js';
import { maxWebhookEventKeyLength } from './limits.js';
import { UtcDateTime } from './values.js';

/** Header with the body's signature: `sha256=` and 64 lowercase hex digits. */
export const WEBHOOK_SIGNATURE_HEADER = 'X-LiveTables-Signature';

/** Prefix of the signature header's value. */
export const WEBHOOK_SIGNATURE_PREFIX = 'sha256=';

/**
 * Optional header with the sender's ID of the event. A repeat of the same key within
 * `webhookDedupeHours` is accepted but runs nothing; without it, the body's SHA-256 is the key.
 */
export const WEBHOOK_EVENT_KEY_HEADER = 'X-LiveTables-Event-Key';

/** A webhook token as it appears in the URL: 32 random bytes, base64url. */
export const WebhookToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export type WebhookToken = z.infer<typeof WebhookToken>;

/** The path of a token's endpoint on the API. */
export const webhookPath = (token: WebhookToken): string => `/hooks/${token}`;

/** An event key: visible ASCII, no spaces. */
export const WebhookEventKey = z
  .string()
  .min(1)
  .max(maxWebhookEventKeyLength)
  .regex(/^[\x21-\x7e]+$/);
export type WebhookEventKey = z.infer<typeof WebhookEventKey>;

/** What anyone may know about a webhook token: never the token or its signing key. */
export const WebhookSummary = z
  .object({
    id: WebhookId,
    workbookId: WorkbookId,
    tableId: TableId,
    cellId: CellId,
    createdAt: UtcDateTime,
    /** When a request with this token last ran the cell; null when never. */
    lastUsedAt: UtcDateTime.nullable(),
  })
  .strict();
export type WebhookSummary = z.infer<typeof WebhookSummary>;

/** Data of `GET /workbooks/:id/cells/:cellId/webhooks`: the cell's active tokens, oldest first. */
export const WebhookList = z.object({ webhooks: z.array(WebhookSummary) }).strict();
export type WebhookList = z.infer<typeof WebhookList>;

/**
 * Data of `POST /workbooks/:id/cells/:cellId/webhooks`: the only answer that carries the token
 * (in `path`) and its signing key. Neither can be shown again.
 */
export const CreatedWebhook = z
  .object({
    webhook: WebhookSummary,
    /** `/hooks/<token>`, on the API's origin. */
    path: z.string().regex(/^\/hooks\/[A-Za-z0-9_-]{43}$/),
    /** The HMAC-SHA256 key for the signature header (its UTF-8 bytes are the key). */
    signingKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict();
export type CreatedWebhook = z.infer<typeof CreatedWebhook>;

/** Data of `DELETE /workbooks/:id/cells/:cellId/webhooks/:webhookId`. */
export const RevokedWebhook = z.object({ id: WebhookId, revoked: z.literal(true) }).strict();
export type RevokedWebhook = z.infer<typeof RevokedWebhook>;

/** Data of `POST /hooks/:token`: the run was requested, or the event key was seen already. */
export const WebhookDelivery = z.object({ status: z.enum(['queued', 'duplicate']) }).strict();
export type WebhookDelivery = z.infer<typeof WebhookDelivery>;
