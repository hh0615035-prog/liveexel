// Creating notifications and sending their emails (P38), for apps/worker only. Like the worker
// repository, its methods take no Actor: the worker acts for a workspace after a run, and the
// recipients come from a notify block, so each one is checked here to be an unblocked member of
// that workspace (never an arbitrary recipient). The anti-spam rules live here, in one
// transaction per cell run: a per-cell cooldown, repeats of the same message within a window, an
// hourly cap per member and per workspace, a daily email cap per workspace, emails only to
// confirmed addresses of members who did not opt out, never after a bounce or complaint, and
// never while the workspace's emails are paused.
import {
  CellId,
  EmailLocale,
  WorkbookId,
  WorkspaceId,
  emailReputationMinSent,
  emailReputationWindowDays,
  emailRetryMillis,
  emailsPerWorkspacePerDay,
  maxEmailBounceRatePercent,
  maxEmailComplaintRatePercent,
  maxEmailSendAttempts,
  notificationDedupeMinutes,
  notificationsPerUserPerHour,
  notificationsPerWorkspacePerHour,
  notifyCellCooldownSeconds,
} from '@livetables/contracts';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Database } from '../db/database.js';
import { sql } from '../db/sql.js';

/** One notify request of a cell's run. */
export interface NotifyRequestInput {
  readonly channel: 'inApp' | 'email';
  /** The filled message (at most maxNotifyMessageLength characters). */
  readonly message: string;
  /** Member IDs (user IDs) from the notify block. */
  readonly recipients: readonly string[];
  /**
   * The worker may email this message: it has an email provider and the message links nowhere
   * but the app. Without it, an email request only makes in-app notifications.
   */
  readonly emailAllowed: boolean;
}

export interface RecordNotificationsInput {
  readonly workspaceId: WorkspaceId;
  readonly workbookId: WorkbookId;
  readonly cellId: CellId;
  /** When the run happened. */
  readonly at: Date;
  readonly requests: readonly NotifyRequestInput[];
}

/** Why a recipient got no notification. */
export type SkipReason = 'notMember' | 'duplicate' | 'userCap' | 'workspaceCap';

export type RecordNotificationsResult =
  /** The workbook is gone (or deleted): nothing was created. */
  | { readonly status: 'gone' }
  /** The cell made a notification within notifyCellCooldownSeconds: nothing was created. */
  | { readonly status: 'cooldown' }
  | {
      readonly status: 'recorded';
      /** In-app notifications created. */
      readonly created: number;
      /** Emails queued for the worker to send. */
      readonly emails: number;
      readonly skipped: Readonly<Record<SkipReason, number>>;
    };

/** An email ready to hand to the provider. */
export interface EmailToSend {
  readonly workspaceId: WorkspaceId;
  readonly id: string;
  /** The member's address (a confirmed one). Personal data: never log it. */
  readonly address: string;
  readonly locale: EmailLocale;
  readonly message: string;
  readonly workbookId: WorkbookId;
  readonly cellId: CellId;
  /** Attempts so far, this one included. */
  readonly attempts: number;
}

/** A bounce or complaint as the email provider reports it. */
export interface BounceReport {
  /** The provider's ID of the report: the same report read twice counts once. */
  readonly providerBounceId: string;
  /** The provider's ID of the email it is about. */
  readonly providerMessageId: string;
  readonly kind: 'bounce' | 'complaint';
  readonly at: Date;
}

const HOUR = sql`interval '1 hour'`;
const DAY = sql`interval '1 day'`;
const HASH = /^[0-9a-f]{64}$/;

const TargetRow = z.object({ paused: z.boolean() });
const CountRow = z.object({ n: z.coerce.number().int() });
const RecipientRow = z.object({
  user_id: z.string(),
  can_email: z.boolean(),
  recent: z.coerce.number().int(),
});
const UserRow = z.object({ user_id: z.string() });
const IdRow = z.object({ id: z.string() });
const ClaimRow = z.object({
  workspace_id: WorkspaceId,
  id: z.string(),
  attempts: z.coerce.number().int(),
  address: z.string(),
  locale: EmailLocale,
  message: z.string(),
  workbook_id: WorkbookId,
  cell_id: CellId,
  allowed: z.boolean(),
});
const AttemptsRow = z.object({ attempts: z.coerce.number().int() });

/** SHA-256 of the parts that make a message the same one: workbook, cell, channel, text. */
export const messageHash = (
  workbookId: string,
  cellId: string,
  channel: NotifyRequestInput['channel'],
  message: string,
): string =>
  createHash('sha256')
    .update(JSON.stringify([workbookId, cellId, channel, message]))
    .digest('hex');

export const createNotificationDeliveryRepository = (db: Database) => ({
  /**
   * Creates the notifications of one cell run (see the file comment for the rules) and queues
   * their emails. Recipients are deduplicated; requests are handled in order.
   */
  recordNotifications: async (
    input: RecordNotificationsInput,
  ): Promise<RecordNotificationsResult> =>
    db.transaction(async (tx): Promise<RecordNotificationsResult> => {
      const { workspaceId, workbookId, cellId, at } = input;
      // Locking the workspace serializes its caps and cooldowns across concurrent runs.
      const [target] = await tx.query(sql`
        SELECT w.emails_paused_at IS NOT NULL AS paused
        FROM workspaces w
        JOIN workbooks b ON b.workspace_id = w.id
        WHERE w.id = ${workspaceId} AND b.id = ${workbookId} AND b.deleted_at IS NULL
        FOR UPDATE OF w`);
      if (target === undefined) return { status: 'gone' };
      const { paused } = TargetRow.parse(target);

      const recent = await tx.query(sql`
        SELECT 1 FROM notifications n
        WHERE n.workspace_id = ${workspaceId} AND n.workbook_id = ${workbookId}
          AND n.cell_id = ${cellId}
          AND n.created_at > ${at}::timestamptz - make_interval(secs => ${notifyCellCooldownSeconds})
        LIMIT 1`);
      if (recent.length > 0) return { status: 'cooldown' };

      const [hourly] = await tx.query(sql`
        SELECT count(*) AS n FROM notifications n
        WHERE n.workspace_id = ${workspaceId} AND n.created_at > ${at}::timestamptz - ${HOUR}`);
      const [daily] = await tx.query(sql`
        SELECT count(*) AS n FROM emails e
        WHERE e.workspace_id = ${workspaceId} AND e.created_at > ${at}::timestamptz - ${DAY}`);
      let workspaceCount = CountRow.parse(hourly).n;
      let emailCount = CountRow.parse(daily).n;

      const wanted = [...new Set(input.requests.flatMap((r) => r.recipients))].sort();
      const members = new Map(
        (
          await tx.query(sql`
            SELECT m.user_id,
              (u.email_confirmed_at IS NOT NULL AND m.email_opt_out_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM email_bounces eb WHERE eb.user_id = m.user_id))
                AS can_email,
              (SELECT count(*) FROM notifications n
                WHERE n.user_id = m.user_id
                  AND n.created_at > ${at}::timestamptz - ${HOUR}) AS recent
            FROM members m
            JOIN users u ON u.id = m.user_id
            WHERE m.workspace_id = ${workspaceId} AND m.user_id = ANY(${wanted}::text[])
              AND m.blocked_at IS NULL
            ORDER BY m.user_id
            FOR UPDATE OF m`)
        ).map((raw) => {
          const row = RecipientRow.parse(raw);
          return [row.user_id, { canEmail: row.can_email, recent: row.recent }] as const;
        }),
      );

      const skipped: Record<SkipReason, number> = {
        notMember: 0,
        duplicate: 0,
        userCap: 0,
        workspaceCap: 0,
      };
      let created = 0;
      let emails = 0;
      for (const request of input.requests) {
        const hash = messageHash(workbookId, cellId, request.channel, request.message);
        const recipients = [...new Set(request.recipients)].sort();
        const repeated = new Set(
          (
            await tx.query(sql`
              SELECT DISTINCT n.user_id FROM notifications n
              WHERE n.workspace_id = ${workspaceId} AND n.message_hash = ${hash}
                AND n.user_id = ANY(${recipients}::text[])
                AND n.created_at > ${at}::timestamptz
                  - make_interval(mins => ${notificationDedupeMinutes})`)
          ).map((raw) => UserRow.parse(raw).user_id),
        );
        for (const userId of recipients) {
          const member = members.get(userId);
          if (member === undefined) {
            skipped.notMember += 1;
            continue;
          }
          if (repeated.has(userId)) {
            skipped.duplicate += 1;
            continue;
          }
          if (member.recent >= notificationsPerUserPerHour) {
            skipped.userCap += 1;
            continue;
          }
          if (workspaceCount >= notificationsPerWorkspacePerHour) {
            skipped.workspaceCap += 1;
            continue;
          }
          const email =
            request.channel === 'email' &&
            request.emailAllowed &&
            member.canEmail &&
            !paused &&
            emailCount < emailsPerWorkspacePerDay;
          const [inserted] = await tx.query(sql`
            INSERT INTO notifications
              (workspace_id, id, user_id, workbook_id, cell_id, message, message_hash, email,
               created_at)
            VALUES (${workspaceId}, gen_random_uuid()::text, ${userId}, ${workbookId}, ${cellId},
              ${request.message}, ${hash}, ${email}, ${at})
            RETURNING id`);
          const notificationId = IdRow.parse(inserted).id;
          if (email) {
            await tx.query(sql`
              INSERT INTO emails (workspace_id, id, notification_id, user_id, status, created_at)
              VALUES (${workspaceId}, gen_random_uuid()::text, ${notificationId}, ${userId},
                'pending', ${at})`);
            emailCount += 1;
            emails += 1;
          }
          repeated.add(userId);
          members.set(userId, { ...member, recent: member.recent + 1 });
          workspaceCount += 1;
          created += 1;
        }
      }
      return { status: 'recorded', created, emails, skipped };
    }),

  /**
   * Takes the oldest pending email that is due (never tried, or its last attempt is at least
   * emailRetryMillis old) for one attempt: counts the attempt and stores `tokenHash` (SHA-256 of
   * this attempt's unsubscribe token). An email whose recipient may no longer get it (opted out,
   * blocked or removed, address not confirmed, bounced, workspace paused) fails as `notAllowed`
   * and the next one is taken. Null when none is due. Safe with several workers (SKIP LOCKED).
   */
  claimNextEmail: async (at: Date, tokenHash: string): Promise<EmailToSend | null> => {
    if (!HASH.test(tokenHash)) throw new TypeError('token hash must be 64 hex digits');
    return db.transaction(async (tx) => {
      for (;;) {
        const [raw] = await tx.query(sql`
          SELECT e.workspace_id, e.id, e.attempts, u.email AS address, u.email_locale AS locale,
            n.message, n.workbook_id, n.cell_id,
            (u.email_confirmed_at IS NOT NULL AND m.user_id IS NOT NULL
              AND m.email_opt_out_at IS NULL AND m.blocked_at IS NULL
              AND w.emails_paused_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM email_bounces eb WHERE eb.user_id = e.user_id))
              AS allowed
          FROM emails e
          JOIN notifications n ON n.workspace_id = e.workspace_id AND n.id = e.notification_id
          JOIN users u ON u.id = e.user_id
          JOIN workspaces w ON w.id = e.workspace_id
          LEFT JOIN members m ON m.workspace_id = e.workspace_id AND m.user_id = e.user_id
          WHERE e.status = 'pending'
            AND (e.last_attempt_at IS NULL OR e.last_attempt_at
              <= ${at}::timestamptz - make_interval(secs => ${emailRetryMillis / 1000}))
          ORDER BY e.created_at, e.id
          LIMIT 1
          FOR UPDATE OF e SKIP LOCKED`);
        if (raw === undefined) return null;
        const row = ClaimRow.parse(raw);
        if (!row.allowed) {
          await tx.query(sql`
            UPDATE emails e SET status = 'failed', error_code = 'notAllowed'
            WHERE e.workspace_id = ${row.workspace_id} AND e.id = ${row.id}`);
          continue;
        }
        await tx.query(sql`
          UPDATE emails e
          SET attempts = e.attempts + 1, last_attempt_at = ${at}, unsubscribe_token_hash = ${tokenHash}
          WHERE e.workspace_id = ${row.workspace_id} AND e.id = ${row.id}`);
        return {
          workspaceId: row.workspace_id,
          id: row.id,
          address: row.address,
          locale: row.locale,
          message: row.message,
          workbookId: row.workbook_id,
          cellId: row.cell_id,
          attempts: row.attempts + 1,
        };
      }
    });
  },

  /** The provider accepted the email. */
  markEmailSent: async (
    workspaceId: WorkspaceId,
    id: string,
    providerMessageId: string,
    at: Date,
  ): Promise<void> => {
    await db.query(sql`
      UPDATE emails e
      SET status = 'sent', provider_message_id = ${providerMessageId}, sent_at = ${at},
        error_code = NULL
      WHERE e.workspace_id = ${workspaceId} AND e.id = ${id} AND e.status = 'pending'`);
  },

  /**
   * An attempt failed with `errorCode`. A `retry`able failure stays pending until
   * maxEmailSendAttempts attempts; any other fails the email.
   */
  markEmailFailed: async (
    workspaceId: WorkspaceId,
    id: string,
    errorCode: string,
    retry: boolean,
  ): Promise<'retry' | 'failed'> => {
    const [raw] = await db.query(sql`
      UPDATE emails e
      SET error_code = ${errorCode},
        status = CASE WHEN ${retry} AND e.attempts < ${maxEmailSendAttempts}
          THEN 'pending' ELSE 'failed' END
      WHERE e.workspace_id = ${workspaceId} AND e.id = ${id} AND e.status = 'pending'
      RETURNING e.attempts`);
    if (raw === undefined) return 'failed';
    return retry && AttemptsRow.parse(raw).attempts < maxEmailSendAttempts ? 'retry' : 'failed';
  },

  /**
   * Stores bounces and complaints about our emails, notification and invitation emails (P39)
   * alike (reports about unknown emails are ignored, a report read again counts once). Returns
   * how many were new.
   */
  recordBounces: async (reports: readonly BounceReport[]): Promise<number> => {
    let added = 0;
    for (const report of reports) {
      const rows = await db.query(sql`
        INSERT INTO email_bounces
          (provider_bounce_id, workspace_id, user_id, invitation_id, kind, bounced_at)
        SELECT ${report.providerBounceId}::text, e.workspace_id, e.user_id, NULL::text,
          ${report.kind}::text, ${report.at}::timestamptz
        FROM emails e
        WHERE e.provider_message_id = ${report.providerMessageId}
        UNION ALL
        SELECT ${report.providerBounceId}::text, i.workspace_id, NULL::text, i.id,
          ${report.kind}::text, ${report.at}::timestamptz
        FROM invitations i
        WHERE i.provider_message_id = ${report.providerMessageId}
        ON CONFLICT (provider_bounce_id) DO NOTHING
        RETURNING provider_bounce_id`);
      added += rows.length;
    }
    return added;
  },

  /**
   * Pauses the emails of every workspace whose bounce or complaint rate over the last
   * emailReputationWindowDays reached its limit (with at least emailReputationMinSent emails
   * sent; invitation emails count too). Returns the workspaces paused now.
   */
  pauseWorkspacesWithBadReputation: async (at: Date): Promise<WorkspaceId[]> => {
    const rows = await db.query(sql`
      WITH sent AS (
        SELECT s.workspace_id, count(*) AS n FROM (
          SELECT e.workspace_id FROM emails e
          WHERE e.status = 'sent'
            AND e.sent_at > ${at}::timestamptz - make_interval(days => ${emailReputationWindowDays})
          UNION ALL
          SELECT i.workspace_id FROM invitations i
          WHERE i.email_status = 'sent'
            AND i.email_sent_at > ${at}::timestamptz
              - make_interval(days => ${emailReputationWindowDays})
        ) s
        GROUP BY s.workspace_id
      ), reports AS (
        SELECT eb.workspace_id,
          count(*) FILTER (WHERE eb.kind = 'bounce') AS bounces,
          count(*) FILTER (WHERE eb.kind = 'complaint') AS complaints
        FROM email_bounces eb
        WHERE eb.bounced_at > ${at}::timestamptz - make_interval(days => ${emailReputationWindowDays})
        GROUP BY eb.workspace_id
      )
      UPDATE workspaces w SET emails_paused_at = ${at}
      FROM sent s JOIN reports r ON r.workspace_id = s.workspace_id
      WHERE w.id = s.workspace_id AND w.emails_paused_at IS NULL
        AND s.n >= ${emailReputationMinSent}
        AND (r.bounces * 100 >= ${maxEmailBounceRatePercent}::numeric * s.n
          OR r.complaints * 100 >= ${maxEmailComplaintRatePercent}::numeric * s.n)
      RETURNING w.id`);
    return rows.map((raw) => WorkspaceId.parse(IdRow.parse(raw).id));
  },
});

export type NotificationDeliveryRepository = ReturnType<
  typeof createNotificationDeliveryRepository
>;
