import { CellValue, type CellId, type TableId, type WorkbookId } from '@livetables/contracts';
import { z } from 'zod';
import { ANY_ROLE, WRITER_ROLES, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { jsonb, sql } from '../db/sql.js';
import { pageSize } from './page.js';

/** Identifies one cell of one workbook. */
export interface CellAddress {
  readonly workbookId: WorkbookId;
  readonly tableId: TableId;
  readonly cellId: CellId;
}

export interface HistoryEntry {
  readonly value: CellValue;
  readonly recordedAt: Date;
}

export type RecordValueResult =
  | { readonly status: 'recorded' }
  /** Not stored: history is off for this cell, the cell has no schema, or nothing changed. */
  | { readonly status: 'skipped' }
  /** Viewers never write. */
  | { readonly status: 'forbidden' };

const HistoryRow = z.object({ value: z.unknown(), recorded_at: z.date() });

/** Past values of live cells (cell_history). */
export const createCellHistoryRepository = (db: Database) => ({
  /**
   * Stores `value` as the cell's newest history entry, but only when the cell has a schema whose
   * settings have historyEnabled, and only when the value differs from the newest stored one.
   * Both conditions, ownership and the role are checked inside the one INSERT statement.
   */
  recordCellValue: async (
    actor: Actor,
    cell: CellAddress,
    value: CellValue,
  ): Promise<RecordValueResult> => {
    if (!hasRole(actor, WRITER_ROLES)) return { status: 'forbidden' };
    const stored = jsonb(CellValue.parse(value));
    const inserted = await db.query(sql`
      INSERT INTO cell_history (workspace_id, workbook_id, table_id, cell_id, value)
      SELECT cs.workspace_id, cs.workbook_id, cs.table_id, cs.cell_id, ${stored}::jsonb
      FROM cell_schemas cs
      WHERE cs.workspace_id = ${actor.workspaceId} AND cs.workbook_id = ${cell.workbookId}
        AND cs.table_id = ${cell.tableId} AND cs.cell_id = ${cell.cellId}
        AND cs.settings @> '{"historyEnabled": true}'::jsonb
        AND ${actorIsMember(actor, WRITER_ROLES)}
        AND ${stored}::jsonb IS DISTINCT FROM (
          SELECT h.value FROM cell_history h
          WHERE h.workspace_id = cs.workspace_id AND h.workbook_id = cs.workbook_id
            AND h.table_id = cs.table_id AND h.cell_id = cs.cell_id
          ORDER BY h.id DESC
          LIMIT 1
        )
      RETURNING id`);
    return inserted.length > 0 ? { status: 'recorded' } : { status: 'skipped' };
  },

  /** A cell's history, newest first, at most `limit` entries (see maxLogEntriesPerPage). */
  listCellHistory: async (
    actor: Actor,
    cell: CellAddress,
    limit?: number,
  ): Promise<HistoryEntry[]> => {
    const rows = await db.query(sql`
      SELECT h.value, h.recorded_at
      FROM cell_history h
      WHERE h.workspace_id = ${actor.workspaceId} AND h.workbook_id = ${cell.workbookId}
        AND h.table_id = ${cell.tableId} AND h.cell_id = ${cell.cellId}
        AND ${actorIsMember(actor, ANY_ROLE)}
      ORDER BY h.id DESC
      LIMIT ${pageSize(limit)}`);
    return rows.map((raw) => {
      const row = HistoryRow.parse(raw);
      return { value: CellValue.parse(row.value), recordedAt: row.recorded_at };
    });
  },
});

export type CellHistoryRepository = ReturnType<typeof createCellHistoryRepository>;
