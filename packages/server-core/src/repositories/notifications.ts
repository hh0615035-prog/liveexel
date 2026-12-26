// In-app notifications and email settings of the signed-in member (P38). Every statement is
// limited to the actor's own notifications in the actor's workspace and checks the membership in
// the database. Notifications are created by the worker (notification-delivery.ts), never here.
import {
  CellId,
  EmailLocale,
  NotificationId,
  WorkbookId,
  maxNotificationsListed,
} from '@livetables/contracts';
import { z } from 'zod';
import { ANY_ROLE, actorIsMember, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { sql } from '../db/sql.js';

export interface NotificationInfo {
  readonly id: NotificationId;
  readonly workbookId: WorkbookId;
  readonly cellId: CellId;
  readonly message: string;
  /** Also sent by email. */
  readonly email: boolean;
  readonly createdAt: Date;
  readonly readAt: Date | null;
}

export interface NotificationPage {
  /** The newest notifications, newest first. */
  readonly notifications: readonly NotificationInfo[];
  /** How many of all the member's notifications in the workspace are unread. */
  readonly unread: number;
}

export interface EmailSettings {
  readonly enabled: boolean;
  readonly locale: EmailLocale;
  readonly addressConfirmed: boolean;
  readonly paused: boolean;
}

const NotificationRow = z.object({
  id: NotificationId,
  workbook_id: WorkbookId,
  cell_id: CellId,
  message: z.string(),
  email: z.boolean(),
  created_at: z.date(),
  read_at: z.date().nullable(),
});
const CountRow = z.object({ n: z.coerce.number().int() });
const SettingsRow = z.object({
  enabled: z.boolean(),
  locale: EmailLocale,
  confirmed: z.boolean(),
  paused: z.boolean(),
});

const infoOf = (raw: unknown): NotificationInfo => {
  const row = NotificationRow.parse(raw);
  return {
    id: row.id,
    workbookId: row.workbook_id,
    cellId: row.cell_id,
    message: row.message,
    email: row.email,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
};

const settingsOf = (raw: unknown): EmailSettings => {
  const row = SettingsRow.parse(raw);
  return {
    enabled: row.enabled,
    locale: row.locale,
    addressConfirmed: row.confirmed,
    paused: row.paused,
  };
};

/** The actor's own notifications in the actor's workspace. */
const own = (actor: Actor) =>
  sql`n.workspace_id = ${actor.workspaceId} AND n.user_id = ${actor.userId}
    AND ${actorIsMember(actor, ANY_ROLE)}`;

const SETTINGS = (actor: Actor) => sql`
  SELECT m.email_opt_out_at IS NULL AS enabled, u.email_locale AS locale,
    u.email_confirmed_at IS NOT NULL AS confirmed, w.emails_paused_at IS NOT NULL AS paused
  FROM members m
  JOIN users u ON u.id = m.user_id
  JOIN workspaces w ON w.id = m.workspace_id
  WHERE m.workspace_id = ${actor.workspaceId} AND m.user_id = ${actor.userId}
    AND ${actorIsMember(actor, ANY_ROLE)}`;

export const createNotificationRepository = (db: Database) => ({
  /** The member's newest notifications (at most `limit`) and the unread count. Any role. */
  listNotifications: async (
    actor: Actor,
    limit: number = maxNotificationsListed,
  ): Promise<NotificationPage> => {
    const size = Math.min(Math.max(1, Math.trunc(limit)), maxNotificationsListed);
    const rows = await db.query(sql`
      SELECT n.id, n.workbook_id, n.cell_id, n.message, n.email, n.created_at, n.read_at
      FROM notifications n
      WHERE ${own(actor)}
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT ${size}`);
    const [count] = await db.query(sql`
      SELECT count(*) AS n FROM notifications n WHERE ${own(actor)} AND n.read_at IS NULL`);
    return { notifications: rows.map(infoOf), unread: CountRow.parse(count).n };
  },

  /** Marks one of the member's notifications read (reading it again changes nothing). */
  markNotificationRead: async (
    actor: Actor,
    id: NotificationId,
  ): Promise<{ readonly status: 'read' } | { readonly status: 'not_found' }> => {
    const rows = await db.query(sql`
      UPDATE notifications n SET read_at = COALESCE(n.read_at, now())
      WHERE ${own(actor)} AND n.id = ${id}
      RETURNING n.id`);
    return rows.length === 0 ? { status: 'not_found' } : { status: 'read' };
  },

  /** Marks every unread notification of the member read; returns how many there were. */
  markAllNotificationsRead: async (actor: Actor): Promise<number> => {
    const rows = await db.query(sql`
      UPDATE notifications n SET read_at = now()
      WHERE ${own(actor)} AND n.read_at IS NULL
      RETURNING n.id`);
    return rows.length;
  },

  /** The member's email settings in the workspace; null when not a member. */
  getEmailSettings: async (actor: Actor): Promise<EmailSettings | null> => {
    const [raw] = await db.query(SETTINGS(actor));
    return raw === undefined ? null : settingsOf(raw);
  },

  /**
   * Turns the member's emails of this workspace on or off and sets the language of the user's
   * emails. Any role (it concerns only the member). Null when not a member.
   */
  setEmailSettings: async (
    actor: Actor,
    settings: { readonly enabled: boolean; readonly locale: EmailLocale },
  ): Promise<EmailSettings | null> =>
    db.transaction(async (tx) => {
      const updated = await tx.query(sql`
        UPDATE members m
        SET email_opt_out_at = CASE WHEN ${settings.enabled} THEN NULL
          ELSE COALESCE(m.email_opt_out_at, now()) END
        WHERE m.workspace_id = ${actor.workspaceId} AND m.user_id = ${actor.userId}
          AND ${actorIsMember(actor, ANY_ROLE)}
        RETURNING m.user_id`);
      if (updated.length === 0) return null;
      await tx.query(sql`
        UPDATE users u SET email_locale = ${settings.locale}
        WHERE u.id = ${actor.userId} AND ${actorIsMember(actor, ANY_ROLE)}`);
      const [raw] = await tx.query(SETTINGS(actor));
      return raw === undefined ? null : settingsOf(raw);
    }),
});

export type NotificationRepository = ReturnType<typeof createNotificationRepository>;
