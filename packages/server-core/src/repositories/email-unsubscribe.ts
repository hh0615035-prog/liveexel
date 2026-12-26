// One-click unsubscribe from notification emails (P38), for apps/api only: POST
// /email/unsubscribe/<token> from an email's List-Unsubscribe header. Its method takes no Actor:
// the request comes from a mail program, not a session; the token (stored as its SHA-256 on the
// email) identifies the member and workspace, and it can only turn their emails off.
import { z } from 'zod';
import type { Database } from '../db/database.js';
import { sql } from '../db/sql.js';

const HASH = /^[0-9a-f]{64}$/;
const Row = z.object({ user_id: z.string() });

export const createEmailUnsubscribeRepository = (db: Database) => ({
  /**
   * Turns off the emails of the workspace for the member the email with this token went to
   * (doing it again changes nothing). `tokenHash` is the SHA-256 of the token, 64 hex digits.
   */
  unsubscribeEmail: async (
    tokenHash: string,
  ): Promise<{ readonly status: 'unsubscribed' } | { readonly status: 'not_found' }> => {
    if (!HASH.test(tokenHash)) return { status: 'not_found' };
    const rows = await db.query(sql`
      UPDATE members m SET email_opt_out_at = COALESCE(m.email_opt_out_at, now())
      FROM emails e
      WHERE e.unsubscribe_token_hash = ${tokenHash}
        AND m.workspace_id = e.workspace_id AND m.user_id = e.user_id
      RETURNING m.user_id`);
    return rows.length === 0 || !Row.safeParse(rows[0]).success
      ? { status: 'not_found' }
      : { status: 'unsubscribed' };
  },
});

export type EmailUnsubscribeRepository = ReturnType<typeof createEmailUnsubscribeRepository>;
