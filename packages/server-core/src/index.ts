// Server-side core: database access and repositories. Imported by apps/api and apps/worker
// only (see tooling/eslint-boundaries.js).
export const packageName = '@livetables/server-core';

export * from './actor.js';
export * from './db/database.js';
export { isUniqueViolation } from './db/errors.js';
export { jsonb, sql, SqlQuery, type SqlParam } from './db/sql.js';
export * from './migrate.js';
export * from './repositories/ai.js';
export * from './repositories/ai-chat.js';
export * from './repositories/auth.js';
export * from './repositories/branches.js';
export * from './repositories/cell-history.js';
export type { CellRunUpdate, StoredRunState } from './repositories/cell-runs.js';
export * from './repositories/idempotency.js';
export * from './repositories/invitations.js';
export * from './repositories/notifications.js';
export * from './repositories/operations-log.js';
export * from './repositories/public-links.js';
export * from './repositories/request-log.js';
export * from './repositories/secrets.js';
export * from './repositories/security-log.js';
export * from './repositories/snapshots.js';
export * from './repositories/webhooks.js';
export * from './repositories/workbooks.js';
export * from './repositories/workspaces.js';
// Across workspaces, for apps/worker only (see the file).
export * from './repositories/worker.js';
// Requests to /hooks/<token>, by token hash, for apps/api only (P37).
export * from './repositories/webhook-delivery.js';
// Creating notifications and sending their emails, for apps/worker only (P38).
export * from './repositories/notification-delivery.js';
// Sending invitation emails, for apps/worker only (P39).
export * from './repositories/invitation-delivery.js';
// One-click unsubscribe by token hash, for apps/api only (P38).
export * from './repositories/email-unsubscribe.js';
// Public view pages and their abuse reports, by link token hash, for apps/api only (P40).
export * from './repositories/public-view.js';
export * from './seed.js';
// The secrets vault without its decryption: using a secret is @livetables/server-core/secret-access.
export * from './vault/keyring.js';
export * from './vault/vault.js';
export * from './workbook-parts.js';
// Product events (P48): signup, workbook created and the workspace's firsts.
export * from './repositories/product-events.js';
// Error tracking, metrics and the health check (P48), for apps/api and apps/worker.
export * from './observability/error-tracker.js';
export * from './observability/health.js';
export * from './observability/metrics.js';
// Database backups (P49): the worker's daily backup into BACKUP_DIR.
export * from './backup/files.js';
