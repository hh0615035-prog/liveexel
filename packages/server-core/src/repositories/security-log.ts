import { redactValue } from '@livetables/logger';
import { z } from 'zod';
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { jsonb, sql } from '../db/sql.js';
import { pageSize } from './page.js';

/** Event name: lowercase, dot-separated, e.g. "access.denied" or "secret.changed". */
export const SecurityEventName = z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/);

/** Short, non-secret facts about an event. Redacted again before storing, like log lines. */
export type SecurityDetail = Readonly<Record<string, string | number | boolean | null>>;

export interface SecurityEvent {
  readonly event: string;
  readonly userId: string | null;
  readonly detail: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
}

const EventRow = z.object({
  event: z.string(),
  user_id: z.string().nullable(),
  detail: z.record(z.string(), z.unknown()),
  created_at: z.date(),
});

/** Security-relevant events (security_log). */
export const createSecurityLogRepository = (db: Database) => ({
  /**
   * Records an event caused by the actor. It is always stored; it is attributed to the actor's
   * workspace only while the actor is a member of it (so a stale session cannot write into a
   * workspace's log).
   */
  logSecurityEvent: async (
    actor: Actor,
    event: string,
    detail: SecurityDetail = {},
  ): Promise<void> => {
    const name = SecurityEventName.parse(event);
    await db.query(sql`
      INSERT INTO security_log (workspace_id, user_id, event, detail)
      SELECT CASE WHEN ${actorIsMember(actor, ANY_ROLE)} THEN ${actor.workspaceId} END,
        u.id, ${name}, ${jsonb(redactValue(detail))}::jsonb
      FROM (SELECT ${actor.userId}::text AS wanted) a
      LEFT JOIN users u ON u.id = a.wanted`);
  },

  /** The newest events of the actor's workspace. Admins only (empty for everyone else). */
  listSecurityEvents: async (actor: Actor, limit?: number): Promise<SecurityEvent[]> => {
    if (!hasRole(actor, ADMIN_ROLES)) return [];
    const rows = await db.query(sql`
      SELECT e.event, e.user_id, e.detail, e.created_at
      FROM security_log e
      WHERE e.workspace_id = ${actor.workspaceId} AND ${actorIsMember(actor, ADMIN_ROLES)}
      ORDER BY e.id DESC
      LIMIT ${pageSize(limit)}`);
    return rows.map((raw) => {
      const row = EventRow.parse(raw);
      return {
        event: row.event,
        userId: row.user_id,
        detail: row.detail,
        createdAt: row.created_at,
      };
    });
  },
});

export type SecurityLogRepository = ReturnType<typeof createSecurityLogRepository>;
