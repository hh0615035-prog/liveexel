// Requests to POST /hooks/<token> (P37). Like the sign-in repository, its method takes no Actor:
// the caller holds no session, only a token, which the API has already checked (format, rate
// limit, the body's HMAC signature) and passes here as its hash. A delivery may do one thing:
// ask the worker to run the token's cell (run_requested_at), when the token is active, the
// workbook not deleted, and the cell still a live cell that allows webhook runs. Repeats of an
// event key within webhookDedupeHours are dropped.
import { CellSettings, webhookDedupeHours } from '@livetables/contracts';
import { z } from 'zod';
import type { Database } from '../db/database.js';
import { sql } from '../db/sql.js';

export type WebhookDeliveryResult =
  /** The cell's run was requested. */
  | { readonly status: 'queued' }
  /** The same event key came within webhookDedupeHours: nothing was requested again. */
  | { readonly status: 'duplicate' }
  /** No active token has this hash, or its workbook is deleted. */
  | { readonly status: 'not_found' }
  /** The cell has no schema any more, or its settings do not allow webhook runs. */
  | { readonly status: 'trigger_off' };

const HASH = /^[0-9a-f]{64}$/;

const TokenRow = z.object({
  workspace_id: z.string(),
  id: z.string(),
  workbook_id: z.string(),
  table_id: z.string(),
  cell_id: z.string(),
  has_schema: z.boolean(),
  settings: z.unknown(),
});

/** Whether stored cell settings allow runs started by a webhook. */
const allowsWebhooks = (settings: unknown): boolean => {
  const parsed = CellSettings.safeParse(settings);
  return parsed.success && parsed.data.webhookTrigger;
};

export const createWebhookDeliveryRepository = (db: Database) => ({
  /**
   * Handles one checked request: `tokenHash` is the token's HMAC-SHA256 (64 hex digits),
   * `eventKey` the sender's event ID (or the body's hash), `at` when it arrived.
   */
  deliverWebhook: async (
    tokenHash: string,
    eventKey: string,
    at: Date,
  ): Promise<WebhookDeliveryResult> => {
    if (!HASH.test(tokenHash)) return { status: 'not_found' };
    return db.transaction(async (tx) => {
      const [raw] = await tx.query(sql`
        SELECT wt.workspace_id, wt.id, wt.workbook_id, wt.table_id, wt.cell_id,
          cs.cell_id IS NOT NULL AS has_schema, cs.settings
        FROM webhook_tokens wt
        JOIN workbooks w ON w.workspace_id = wt.workspace_id AND w.id = wt.workbook_id
        LEFT JOIN cell_schemas cs ON cs.workspace_id = wt.workspace_id
          AND cs.workbook_id = wt.workbook_id AND cs.table_id = wt.table_id
          AND cs.cell_id = wt.cell_id
        WHERE wt.token_hash = ${tokenHash} AND wt.revoked_at IS NULL AND w.deleted_at IS NULL
        FOR UPDATE OF wt`);
      if (raw === undefined) return { status: 'not_found' };
      const token = TokenRow.parse(raw);
      if (!token.has_schema || !allowsWebhooks(token.settings)) return { status: 'trigger_off' };

      // A key seen within the window is a repeat; an older row counts as new and is renewed.
      const fresh = await tx.query(sql`
        INSERT INTO webhook_events (workspace_id, token_id, event_key, received_at)
        VALUES (${token.workspace_id}, ${token.id}, ${eventKey}, ${at})
        ON CONFLICT (workspace_id, token_id, event_key) DO UPDATE
          SET received_at = EXCLUDED.received_at
          WHERE webhook_events.received_at
            <= EXCLUDED.received_at - make_interval(hours => ${webhookDedupeHours}::integer)
        RETURNING 1 AS accepted`);
      if (fresh.length === 0) return { status: 'duplicate' };

      await tx.query(sql`
        UPDATE cell_schemas cs SET run_requested_at = ${at}
        WHERE cs.workspace_id = ${token.workspace_id} AND cs.workbook_id = ${token.workbook_id}
          AND cs.table_id = ${token.table_id} AND cs.cell_id = ${token.cell_id}`);
      await tx.query(sql`
        UPDATE webhook_tokens wt SET last_used_at = ${at}
        WHERE wt.workspace_id = ${token.workspace_id} AND wt.id = ${token.id}`);
      return { status: 'queued' };
    });
  },
});

export type WebhookDeliveryRepository = ReturnType<typeof createWebhookDeliveryRepository>;
