// Sending invitation emails (P39), for apps/worker only. Like the notification delivery
// repository its methods take no Actor: the worker sends the emails of every workspace. An
// invitation's address was typed by an admin of the workspace (the API checked the role and the
// daily cap), so it is the only email that goes to someone who is not a member yet. It is never
// sent once the invitation is revoked, accepted or expired, while the workspace's emails are
// paused, or to an address that bounced or complained before. Each attempt stores the SHA-256
// of a new token: the token itself exists only in the email.
import {
  EmailLocale,
  InvitationId,
  Role,
  WorkspaceId,
  emailRetryMillis,
  maxEmailSendAttempts,
} from '@livetables/contracts';
import { z } from 'zod';
import type { Database } from '../db/database.js';
import { sql } from '../db/sql.js';

/** An invitation email ready to hand to the provider. */
export interface InvitationEmailToSend {
  readonly workspaceId: WorkspaceId;
  readonly id: InvitationId;
  /** The invited address. Personal data: never log it. */
  readonly address: string;
  readonly locale: EmailLocale;
  readonly role: Role;
  /** The workspace's name (user text). */
  readonly workspaceName: string;
  /** The inviting admin's display name (user text); null when their account is gone. */
  readonly inviterName: string | null;
  readonly expiresAt: Date;
  /** Attempts so far, this one included. */
  readonly attempts: number;
}

const HASH = /^[0-9a-f]{64}$/;

const ClaimRow = z.object({
  workspace_id: WorkspaceId,
  id: InvitationId,
  address: z.string(),
  locale: EmailLocale,
  role: Role,
  workspace_name: z.string(),
  inviter_name: z.string().nullable(),
  expires_at: z.date(),
  attempts: z.coerce.number().int(),
  allowed: z.boolean(),
});
const AttemptsRow = z.object({ attempts: z.coerce.number().int() });

export const createInvitationDeliveryRepository = (db: Database) => ({
  /**
   * Takes the oldest invitation whose email is pending and due (never tried, or its last attempt
   * is at least emailRetryMillis old) for one attempt: counts it and stores `tokenHash` (SHA-256
   * of this attempt's link token). One that may not be sent any more (see the file comment)
   * fails as `notAllowed` and the next one is taken. Null when none is due. Safe with several
   * workers (SKIP LOCKED).
   */
  claimNextInvitationEmail: async (
    at: Date,
    tokenHash: string,
  ): Promise<InvitationEmailToSend | null> => {
    if (!HASH.test(tokenHash)) throw new TypeError('token hash must be 64 hex digits');
    return db.transaction(async (tx) => {
      for (;;) {
        const [raw] = await tx.query(sql`
          SELECT i.workspace_id, i.id, i.email AS address, i.locale, i.role,
            w.name AS workspace_name, inviter.display_name AS inviter_name, i.expires_at,
            i.email_attempts AS attempts,
            (i.accepted_at IS NULL AND i.revoked_at IS NULL
              AND i.expires_at > ${at}::timestamptz AND w.emails_paused_at IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM email_bounces eb
                LEFT JOIN users bu ON bu.id = eb.user_id
                LEFT JOIN invitations bi
                  ON bi.workspace_id = eb.workspace_id AND bi.id = eb.invitation_id
                WHERE bu.email = i.email OR bi.email = i.email)) AS allowed
          FROM invitations i
          JOIN workspaces w ON w.id = i.workspace_id
          LEFT JOIN users inviter ON inviter.id = i.invited_by
          WHERE i.email_status = 'pending'
            AND (i.email_last_attempt_at IS NULL OR i.email_last_attempt_at
              <= ${at}::timestamptz - make_interval(secs => ${emailRetryMillis / 1000}))
          ORDER BY i.created_at, i.id
          LIMIT 1
          FOR UPDATE OF i SKIP LOCKED`);
        if (raw === undefined) return null;
        const row = ClaimRow.parse(raw);
        if (!row.allowed) {
          await tx.query(sql`
            UPDATE invitations i SET email_status = 'failed', email_error_code = 'notAllowed'
            WHERE i.workspace_id = ${row.workspace_id} AND i.id = ${row.id}`);
          continue;
        }
        await tx.query(sql`
          UPDATE invitations i
          SET email_attempts = i.email_attempts + 1, email_last_attempt_at = ${at},
            token_hash = ${tokenHash}
          WHERE i.workspace_id = ${row.workspace_id} AND i.id = ${row.id}`);
        return {
          workspaceId: row.workspace_id,
          id: row.id,
          address: row.address,
          locale: row.locale,
          role: row.role,
          workspaceName: row.workspace_name,
          inviterName: row.inviter_name,
          expiresAt: row.expires_at,
          attempts: row.attempts + 1,
        };
      }
    });
  },

  /** The provider accepted the invitation email. */
  markInvitationEmailSent: async (
    workspaceId: WorkspaceId,
    id: InvitationId,
    providerMessageId: string,
    at: Date,
  ): Promise<void> => {
    await db.query(sql`
      UPDATE invitations i
      SET email_status = 'sent', provider_message_id = ${providerMessageId}, email_sent_at = ${at},
        email_error_code = NULL
      WHERE i.workspace_id = ${workspaceId} AND i.id = ${id} AND i.email_status = 'pending'`);
  },

  /**
   * An attempt failed with `errorCode`. A `retry`able failure stays pending until
   * maxEmailSendAttempts attempts; any other fails the email.
   */
  markInvitationEmailFailed: async (
    workspaceId: WorkspaceId,
    id: InvitationId,
    errorCode: string,
    retry: boolean,
  ): Promise<'retry' | 'failed'> => {
    const [raw] = await db.query(sql`
      UPDATE invitations i
      SET email_error_code = ${errorCode},
        email_status = CASE WHEN ${retry} AND i.email_attempts < ${maxEmailSendAttempts}
          THEN 'pending' ELSE 'failed' END
      WHERE i.workspace_id = ${workspaceId} AND i.id = ${id} AND i.email_status = 'pending'
      RETURNING i.email_attempts AS attempts`);
    if (raw === undefined) return 'failed';
    return retry && AttemptsRow.parse(raw).attempts < maxEmailSendAttempts ? 'retry' : 'failed';
  },
});

export type InvitationDeliveryRepository = ReturnType<typeof createInvitationDeliveryRepository>;
