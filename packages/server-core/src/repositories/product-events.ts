// Product events (P48, table product_events): signup, workbook created, and the workspace's first
// schema, live cell and public link. Recorded by the server, never by the browser: no cookies,
// no third-party analytics, no IP address or user agent. An event is recorded only for a member
// who is not blocked, in their own workspace, and only for a live (not deleted) workbook of that
// workspace; a "first_*" event already recorded, or a second "signup" of the user, is ignored.
import { ProductEvent, type WorkbookId } from '@livetables/contracts';
import { ANY_ROLE, actorIsMember, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { sql } from '../db/sql.js';

export const createProductEventRepository = (db: Database) => ({
  /**
   * Records `event` for the actor (and `workbookId`, which must be a live workbook of the actor's
   * workspace). True when it was recorded now; false when it was recorded before ("first_*",
   * "signup") or the actor or workbook does not qualify.
   */
  recordProductEvent: async (
    actor: Actor,
    event: ProductEvent,
    workbookId: WorkbookId | null = null,
  ): Promise<boolean> => {
    const checked = ProductEvent.parse(event);
    const workbook =
      workbookId === null
        ? sql`TRUE`
        : sql`EXISTS (
            SELECT 1 FROM workbooks w
            WHERE w.id = ${workbookId} AND w.workspace_id = ${actor.workspaceId}
              AND w.deleted_at IS NULL
          )`;
    const rows = await db.query(sql`
      INSERT INTO product_events (workspace_id, user_id, event, workbook_id)
      SELECT ${actor.workspaceId}, ${actor.userId}, ${checked}, ${workbookId}
      WHERE ${actorIsMember(actor, ANY_ROLE)} AND ${workbook}
      ON CONFLICT DO NOTHING
      RETURNING id`);
    return rows.length > 0;
  },
});

export type ProductEventRepository = ReturnType<typeof createProductEventRepository>;
