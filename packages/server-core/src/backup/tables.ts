// The tables a database backup holds (P49), in foreign-key order: every table comes after the
// tables it references, so a restore can insert them one after another. Each name is written as
// a literal `sql` fragment (no identifier is ever spliced in from a value, invariant 5). Not
// included: pgmigrations (the restore runs the migrations instead) and the pg-boss schema (jobs
// are transient). A test checks this list against the migrated database: a migration that adds a
// table must add it here too.
import { sql, type SqlQuery } from '../db/sql.js';

export interface BackupTable {
  /** The table's name, as it appears in a backup file. */
  readonly name: string;
  /** The same name as a statement fragment. */
  readonly ident: SqlQuery;
}

const table = (name: string, ident: SqlQuery): BackupTable => ({ name, ident });

export const BACKUP_TABLES: readonly BackupTable[] = [
  table('ai_daily_usage', sql`ai_daily_usage`),
  table('users', sql`users`),
  table('workspaces', sql`workspaces`),
  table('idempotency_keys', sql`idempotency_keys`),
  table('invitations', sql`invitations`),
  table('members', sql`members`),
  table('product_events', sql`product_events`),
  table('request_log', sql`request_log`),
  table('secrets', sql`secrets`),
  table('security_log', sql`security_log`),
  table('sessions', sql`sessions`),
  table('workbooks', sql`workbooks`),
  table('ai_usage', sql`ai_usage`),
  table('branches', sql`branches`),
  table('email_bounces', sql`email_bounces`),
  table('notifications', sql`notifications`),
  table('operations_log', sql`operations_log`),
  table('public_links', sql`public_links`),
  table('snapshots', sql`snapshots`),
  table('tables', sql`tables`),
  table('value_chunks', sql`value_chunks`),
  table('webhook_tokens', sql`webhook_tokens`),
  table('abuse_reports', sql`abuse_reports`),
  table('branch_changes', sql`branch_changes`),
  table('cell_schemas', sql`cell_schemas`),
  table('emails', sql`emails`),
  table('webhook_events', sql`webhook_events`),
  table('ai_chat_messages', sql`ai_chat_messages`),
  table('cell_history', sql`cell_history`),
];
