// Observability contracts (P48): error reports the web app sends to the API, the service status
// with the degradation banner (GET /status), the extended health check (GET /health), and the
// product events the server records (no cookies, no third-party analytics).
import { z } from 'zod';
import {
  maxDegradationBannerChars,
  maxErrorMessageChars,
  maxErrorStackChars,
  maxNameLength,
} from './limits.js';
import { UtcDateTime } from './values.js';

/** How the web app noticed an error. */
export const ClientErrorKind = z.enum([
  /** An uncaught exception (window "error"). */
  'error',
  /** A rejected promise nobody handled. */
  'unhandledRejection',
  /** An error React reported while rendering. */
  'render',
]);
export type ClientErrorKind = z.infer<typeof ClientErrorKind>;

/**
 * Body of POST /client-errors: one error of the web app, scrubbed of personal data in the
 * browser (and again on the server). The path has no query string or fragment.
 */
export const ClientErrorReport = z
  .object({
    kind: ClientErrorKind,
    /** The error's class name, such as "TypeError". */
    name: z
      .string()
      .min(1)
      .max(maxNameLength)
      .regex(/^[A-Za-z_$][A-Za-z0-9_$.]*$/),
    message: z.string().max(maxErrorMessageChars),
    stack: z.string().max(maxErrorStackChars).optional(),
    /** The page's path, such as "/workbooks/wb_1". */
    path: z
      .string()
      .max(2_048)
      .regex(/^\/[^?#\s]*$/),
    occurredAt: UtcDateTime,
  })
  .strict();
export type ClientErrorReport = z.infer<typeof ClientErrorReport>;

/** Answer of POST /client-errors. */
export const ClientErrorReceipt = z.object({ received: z.literal(true) }).strict();
export type ClientErrorReceipt = z.infer<typeof ClientErrorReceipt>;

/**
 * Answer of GET /status: the operator's degradation banner, shown on every page of the web app
 * while it is set; null when it is not. Plain text, never markup.
 */
export const ServiceStatus = z
  .object({ banner: z.string().min(1).max(maxDegradationBannerChars).nullable() })
  .strict();
export type ServiceStatus = z.infer<typeof ServiceStatus>;

/** ok: everything works; degraded: slow, or the banner is set; down: the database is unreachable. */
export const HealthStatus = z.enum(['ok', 'degraded', 'down']);
export type HealthStatus = z.infer<typeof HealthStatus>;

export const HealthCheck = z
  .object({
    status: HealthStatus,
    /** How long the check took, in milliseconds. */
    latencyMillis: z.number().min(0),
  })
  .strict();
export type HealthCheck = z.infer<typeof HealthCheck>;

/**
 * Answer of GET /health (plain JSON, not the envelope: load balancers read it). 200 unless the
 * status is "down" (503). Carries no personal data, no counts of users or workbooks.
 */
export const HealthReport = z
  .object({
    status: HealthStatus,
    checks: z.object({ database: HealthCheck }).strict(),
    /** Seconds since the API process started. */
    uptimeSeconds: z.int().min(0),
    /** Which optional parts are on (metrics: GET /metrics is enabled by its token). */
    features: z.object({ ai: z.boolean(), webhooks: z.boolean(), metrics: z.boolean() }).strict(),
    /** Whether a degradation banner is set (its text is served by GET /status). */
    degradationBanner: z.boolean(),
  })
  .strict();
export type HealthReport = z.infer<typeof HealthReport>;

/** The product events the server records, each at most once where its name says "first". */
export const PRODUCT_EVENTS = [
  /** A user signed in for the first time (their account and personal workspace were created). */
  'signup',
  /** A workbook was created (every time). */
  'workbook_created',
  /** The workspace's first cell schema was saved (to main or to a member's draft). */
  'first_schema_saved',
  /** The workspace's first live cell: a schema that runs by itself (httpGet, schedule, webhook). */
  'first_live_cell',
  /** The workspace's first public link was created. */
  'first_public_link',
] as const;
export const ProductEvent = z.enum(PRODUCT_EVENTS);
export type ProductEvent = z.infer<typeof ProductEvent>;
