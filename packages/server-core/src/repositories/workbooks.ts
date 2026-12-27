import {
  applyMigrations,
  CellErrorCode,
  UserId,
  Workbook,
  WorkbookId,
  type BranchId,
  type CellValue,
  type Operation,
  type WorkspaceId,
  type ServerCellState,
  type WorkbookValues,
} from '@livetables/contracts';
import { z } from 'zod';
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database, Queryable } from '../db/database.js';
import { jsonb, sql, type SqlQuery } from '../db/sql.js';
import {
  changedValues,
  recordChangedHistory,
  runStatesSince,
  updateCellRuns,
  type CellRunUpdate,
} from './cell-runs.js';
import { appendOperationLog, type LogOrigin, type LogRollback } from './operations-log.js';
import {
  assembleWorkbook,
  diffParts,
  rewriteParts,
  splitWorkbook,
  type PartChanges,
  type StoredChunk,
  type StoredSchema,
  type StoredTable,
} from '../workbook-parts.js';

/** A workbook in a list: no tables. */
export interface WorkbookSummary {
  readonly id: WorkbookId;
  readonly name: string;
  readonly revision: number;
  readonly updatedAt: Date;
}

/** How many parts a save wrote (rows upserted or deleted), by kind. */
export interface WrittenParts {
  readonly header: boolean;
  readonly tables: number;
  readonly chunks: number;
  readonly schemas: number;
}

export type CreateWorkbookResult =
  | { readonly status: 'created'; readonly written: WrittenParts }
  /** Not an admin of the workspace (members create through drafts; viewers never write). */
  | { readonly status: 'forbidden' }
  /** A workbook with this id exists already. */
  | { readonly status: 'id_taken' };

/** A loaded workbook with its values version (how many times its values changed). */
export interface WorkbookState {
  readonly workbook: Workbook;
  readonly valuesVersion: number;
}

/** Optional parts of a save besides the workbook itself. */
export interface SaveOptions {
  /**
   * Refuse with `values_changed` unless the stored values version is still this one: values
   * written meanwhile (by the worker) would otherwise be overwritten with older ones.
   */
  readonly valuesVersion?: number;
  /** The run state of the live cells this save recomputed or ran. */
  readonly cells?: readonly CellRunUpdate[];
  /**
   * The user's operations this save applied (P41), appended to the operations log as revision
   * `next.revision` with the actor as author, in the same transaction. Only with a new revision.
   */
  readonly operations?: readonly Operation[];
  /**
   * The save merges this submitted draft (P43): it must still be submitted (locked until commit,
   * else `draft_changed` and nothing is written); the operations are logged with the draft's
   * author and name, and the draft becomes approved, with the actor as decider and `note`.
   */
  readonly merge?: { readonly branchId: BranchId; readonly note: string | null };
  /**
   * The save is a rollback (P44): the operations are the inverses, logged with what they
   * restored. Not with `merge`.
   */
  readonly rollback?: LogRollback;
}

export type SaveWorkbookResult =
  | {
      readonly status: 'saved';
      readonly revision: number;
      /** The values version after the save: one more when a value or a cell's state changed. */
      readonly valuesVersion: number;
      readonly written: WrittenParts;
    }
  | { readonly status: 'forbidden' }
  /** No such workbook in the actor's workspace (or the actor is no longer a member). */
  | { readonly status: 'not_found' }
  /** Someone saved first: the stored revision is not `previous.revision`. Reload and retry. */
  | { readonly status: 'conflict'; readonly revision: number }
  /** Same revision, but values changed after `options.valuesVersion`: load again and redo. */
  | { readonly status: 'values_changed'; readonly valuesVersion: number }
  /** `options.merge`: the draft is no longer submitted (decided meanwhile) or not found. */
  | { readonly status: 'draft_changed' };

export type DeleteWorkbookResult =
  | { readonly status: 'deleted' }
  /** Not an admin of the workspace. */
  | { readonly status: 'forbidden' }
  /** No such workbook in the actor's workspace, or it is deleted already. */
  | { readonly status: 'not_found' };

const HeaderRow = z.object({
  id: z.string(),
  workspace_id: z.string(),
  name: z.string(),
  schema_version: z.int(),
  revision: z.int(),
  custom_blocks: z.array(z.unknown()).nullable(),
  values_version: z.int(),
});
const TableRow = z.object({
  id: z.string(),
  name: z.string(),
  position: z.unknown(),
  size: z.unknown(),
  columns: z.array(z.unknown()),
  rows: z.array(z.unknown()),
  merges: z.array(z.unknown()).nullable(),
});
const ChunkRow = z.object({
  table_id: z.string(),
  column_id: z.string(),
  chunk_index: z.int(),
  cells: z.array(z.unknown()),
});
const SchemaRow = z.object({
  table_id: z.string(),
  cell_id: z.string(),
  schema: z.unknown(),
  settings: z.unknown(),
});
const SummaryRow = z.object({
  id: WorkbookId,
  name: z.string(),
  revision: z.int(),
  updated_at: z.date(),
});
const RevisionRow = z.object({ revision: z.int(), values_version: z.int() });
const SavedRow = z.object({ schema_version: z.int(), values_version: z.int() });
const MergedDraftRow = z.object({ author_id: UserId, name: z.string().nullable() });
const OkRow = z.object({ ok: z.boolean() });

/**
 * Writes the changed parts of a workbook whose header row exists already (and was checked or
 * written in this transaction). Every statement is limited to the actor's workspace.
 */
const writeParts = async (
  tx: Queryable,
  actor: Actor,
  workbookId: WorkbookId,
  changes: PartChanges,
): Promise<Omit<WrittenParts, 'header'>> => {
  const ws = actor.workspaceId;

  if (changes.deleteTables.length > 0) {
    await tx.query(sql`
      DELETE FROM tables
      WHERE workspace_id = ${ws} AND workbook_id = ${workbookId}
        AND id = ANY(${changes.deleteTables}::text[])`);
  }

  const tables = changes.upsertTables;
  if (tables.length > 0) {
    await tx.query(sql`
      INSERT INTO tables (
        workspace_id, workbook_id, id, sort_order, name, position, size, columns, rows, merges
      )
      SELECT ${ws}, ${workbookId}, t.id, t.sort_order, t.name, t.position, t.size, t.columns,
        t.rows, t.merges
      FROM unnest(
        ${tables.map((t) => t.id)}::text[],
        ${tables.map((t) => t.sortOrder)}::integer[],
        ${tables.map((t) => t.name)}::text[],
        ${tables.map((t) => jsonb(t.position))}::jsonb[],
        ${tables.map((t) => jsonb(t.size))}::jsonb[],
        ${tables.map((t) => jsonb(t.columns))}::jsonb[],
        ${tables.map((t) => jsonb(t.rows))}::jsonb[],
        ${tables.map((t) => (t.merges === null ? null : jsonb(t.merges)))}::jsonb[]
      ) AS t(id, sort_order, name, position, size, columns, rows, merges)
      ON CONFLICT (workspace_id, workbook_id, id) DO UPDATE SET
        sort_order = EXCLUDED.sort_order,
        name = EXCLUDED.name,
        position = EXCLUDED.position,
        size = EXCLUDED.size,
        columns = EXCLUDED.columns,
        rows = EXCLUDED.rows,
        merges = EXCLUDED.merges`);
  }

  const deadChunks = changes.deleteChunks;
  if (deadChunks.length > 0) {
    await tx.query(sql`
      DELETE FROM value_chunks v
      USING unnest(
        ${deadChunks.map((c) => c.tableId)}::text[],
        ${deadChunks.map((c) => c.columnId)}::text[],
        ${deadChunks.map((c) => c.chunkIndex)}::integer[]
      ) AS d(table_id, column_id, chunk_index)
      WHERE v.workspace_id = ${ws} AND v.workbook_id = ${workbookId}
        AND v.table_id = d.table_id AND v.column_id = d.column_id
        AND v.chunk_index = d.chunk_index`);
  }

  const chunks = changes.upsertChunks;
  if (chunks.length > 0) {
    await tx.query(sql`
      INSERT INTO value_chunks (workspace_id, workbook_id, table_id, column_id, chunk_index, cells)
      SELECT ${ws}, ${workbookId}, c.table_id, c.column_id, c.chunk_index, c.cells
      FROM unnest(
        ${chunks.map((c) => c.tableId)}::text[],
        ${chunks.map((c) => c.columnId)}::text[],
        ${chunks.map((c) => c.chunkIndex)}::integer[],
        ${chunks.map((c) => jsonb(c.cells))}::jsonb[]
      ) AS c(table_id, column_id, chunk_index, cells)
      ON CONFLICT (workspace_id, workbook_id, table_id, column_id, chunk_index)
        DO UPDATE SET cells = EXCLUDED.cells`);
  }

  const deadSchemas = changes.deleteSchemas;
  if (deadSchemas.length > 0) {
    await tx.query(sql`
      DELETE FROM cell_schemas s
      USING unnest(
        ${deadSchemas.map((s) => s.tableId)}::text[],
        ${deadSchemas.map((s) => s.cellId)}::text[]
      ) AS d(table_id, cell_id)
      WHERE s.workspace_id = ${ws} AND s.workbook_id = ${workbookId}
        AND s.table_id = d.table_id AND s.cell_id = d.cell_id`);
  }

  const schemas = changes.upsertSchemas;
  if (schemas.length > 0) {
    await tx.query(sql`
      INSERT INTO cell_schemas (
        workspace_id, workbook_id, table_id, cell_id, row_id, column_id, schema, settings
      )
      SELECT ${ws}, ${workbookId}, s.table_id, s.cell_id, s.row_id, s.column_id, s.schema,
        s.settings
      FROM unnest(
        ${schemas.map((s) => s.tableId)}::text[],
        ${schemas.map((s) => s.cellId)}::text[],
        ${schemas.map((s) => s.rowId)}::text[],
        ${schemas.map((s) => s.columnId)}::text[],
        ${schemas.map((s) => jsonb(s.schema))}::jsonb[],
        ${schemas.map((s) => (s.settings === null ? null : jsonb(s.settings)))}::jsonb[]
      ) AS s(table_id, cell_id, row_id, column_id, schema, settings)
      ON CONFLICT (workspace_id, workbook_id, table_id, cell_id) DO UPDATE SET
        row_id = EXCLUDED.row_id,
        column_id = EXCLUDED.column_id,
        schema = EXCLUDED.schema,
        settings = EXCLUDED.settings`);
  }

  return {
    tables: changes.deleteTables.length + tables.length,
    chunks: deadChunks.length + chunks.length,
    schemas: deadSchemas.length + schemas.length,
  };
};

/**
 * Loads and assembles one workbook of workspace `ws` with its values version, inside the
 * caller's transaction. Every statement also requires `access`, a condition on the database
 * (such as the actor's membership, or an active public link to the workbook): without it, no
 * row is read.
 */
export const loadStateWhere = async (
  tx: Queryable,
  ws: WorkspaceId,
  id: WorkbookId,
  access: SqlQuery,
): Promise<WorkbookState | null> => {
  const member = access;
  const [headerRaw] = await tx.query(sql`
    SELECT w.id, w.workspace_id, w.name, w.schema_version, w.revision, w.custom_blocks,
      w.values_version
    FROM workbooks w
    WHERE w.id = ${id} AND w.workspace_id = ${ws} AND w.deleted_at IS NULL AND ${member}`);
  if (headerRaw === undefined) return null;
  const header = HeaderRow.parse(headerRaw);

  const tableRows = await tx.query(sql`
    SELECT t.id, t.name, t.position, t.size, t.columns, t.rows, t.merges
    FROM tables t
    WHERE t.workspace_id = ${ws} AND t.workbook_id = ${id} AND ${member}
    ORDER BY t.sort_order, t.id`);
  const chunkRows = await tx.query(sql`
    SELECT c.table_id, c.column_id, c.chunk_index, c.cells
    FROM value_chunks c
    WHERE c.workspace_id = ${ws} AND c.workbook_id = ${id} AND ${member}
    ORDER BY c.table_id, c.column_id, c.chunk_index`);
  const schemaRows = await tx.query(sql`
    SELECT s.table_id, s.cell_id, s.schema, s.settings
    FROM cell_schemas s
    WHERE s.workspace_id = ${ws} AND s.workbook_id = ${id} AND ${member}`);

  const stored = {
    header: {
      id: header.id,
      workspaceId: header.workspace_id,
      name: header.name,
      schemaVersion: header.schema_version,
      revision: header.revision,
      customBlocks: header.custom_blocks,
    },
    tables: tableRows.map((raw): StoredTable => TableRow.parse(raw)),
    chunks: chunkRows.map((raw): StoredChunk => {
      const row = ChunkRow.parse(raw);
      return {
        tableId: row.table_id,
        columnId: row.column_id,
        chunkIndex: row.chunk_index,
        cells: row.cells,
      };
    }),
    schemas: schemaRows.map((raw): StoredSchema => {
      const row = SchemaRow.parse(raw);
      return {
        tableId: row.table_id,
        cellId: row.cell_id,
        schema: row.schema,
        settings: row.settings,
      };
    }),
  };
  const assembled = assembleWorkbook(stored);
  const workbook = Workbook.parse(
    applyMigrations({ ...assembled, schemaVersion: stored.header.schemaVersion }),
  );
  return { workbook, valuesVersion: header.values_version };
};

/** Loads one workbook of the actor's workspace (any member), inside the caller's transaction. */
const loadState = (tx: Queryable, actor: Actor, id: WorkbookId): Promise<WorkbookState | null> =>
  loadStateWhere(tx, actor.workspaceId, id, actorIsMember(actor, ANY_ROLE));

/**
 * Records what a save did to values: run state of live cells, history (when `history`), and one
 * more values version when anything a client shows changed. Returns the values version after the save.
 */
const recordValueChanges = async (
  tx: Queryable,
  actor: Actor,
  previous: Workbook | null,
  next: Workbook,
  storedVersion: number,
  cells: readonly CellRunUpdate[],
  history: boolean,
): Promise<number> => {
  const changed = changedValues(previous, next);
  const newVersion = storedVersion + 1;
  const bumped = await updateCellRuns(tx, actor, next.id, cells, changed, newVersion);
  if (history) await recordChangedHistory(tx, actor, next.id, changed);
  if (changed.length === 0 && bumped === 0) return storedVersion;
  await tx.query(sql`
    UPDATE workbooks w SET values_version = ${newVersion}
    WHERE w.id = ${next.id} AND w.workspace_id = ${actor.workspaceId}
      AND ${actorIsMember(actor, ADMIN_ROLES)}`);
  return newVersion;
};

/**
 * Workbook storage. Every method takes the acting user first and limits its queries to the
 * actor's workspace, checking membership (and the role, for writes) inside the query itself.
 * IDs sent by a client are never trusted: a workbook of another workspace is simply not found.
 */
export const createWorkbookRepository = (db: Database) => ({
  /** The workbooks of the actor's workspace that are not deleted, by name. */
  listWorkbooks: async (actor: Actor): Promise<WorkbookSummary[]> => {
    const rows = await db.query(sql`
      SELECT w.id, w.name, w.revision, w.updated_at
      FROM workbooks w
      WHERE w.workspace_id = ${actor.workspaceId} AND w.deleted_at IS NULL
        AND ${actorIsMember(actor, ANY_ROLE)}
      ORDER BY w.name, w.id`);
    return rows.map((raw) => {
      const row = SummaryRow.parse(raw);
      return { id: row.id, name: row.name, revision: row.revision, updatedAt: row.updated_at };
    });
  },

  /**
   * Stores a new workbook in the actor's workspace (whatever `workbook.workspaceId` says).
   * Admins only: members create through drafts, viewers never write.
   */
  createWorkbook: async (
    actor: Actor,
    workbook: Workbook,
    cells: readonly CellRunUpdate[] = [],
  ): Promise<CreateWorkbookResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    const parts = splitWorkbook(workbook);
    const blocks = parts.header.customBlocks;
    return db.transaction(async (tx): Promise<CreateWorkbookResult> => {
      const inserted = await tx.query(sql`
        INSERT INTO workbooks (id, workspace_id, name, schema_version, revision, custom_blocks)
        SELECT ${workbook.id}, ${actor.workspaceId}, ${workbook.name}, ${workbook.schemaVersion},
          ${workbook.revision}, ${blocks === null ? null : jsonb(blocks)}::jsonb
        WHERE ${actorIsMember(actor, ADMIN_ROLES)}
        ON CONFLICT DO NOTHING
        RETURNING id`);
      if (inserted.length === 0) {
        const [raw] = await tx.query(sql`SELECT ${actorIsMember(actor, ADMIN_ROLES)} AS ok`);
        return OkRow.parse(raw).ok ? { status: 'id_taken' } : { status: 'forbidden' };
      }
      const written = await writeParts(tx, actor, workbook.id, diffParts(null, parts));
      // A new cell is no value change: no history yet.
      await recordValueChanges(tx, actor, null, workbook, 0, cells, false);
      return { status: 'created', written: { header: true, ...written } };
    });
  },

  /**
   * Assembles a workbook from its stored parts, migrated to the current data format and
   * validated. Null when there is no such workbook in the actor's workspace, or it is deleted.
   */
  loadWorkbook: async (actor: Actor, id: WorkbookId): Promise<Workbook | null> => {
    const state = await db.transaction((tx) => loadState(tx, actor, id), { readOnly: true });
    return state?.workbook ?? null;
  },

  /** Like loadWorkbook, with the workbook's values version (read in the same transaction). */
  loadWorkbookState: async (actor: Actor, id: WorkbookId): Promise<WorkbookState | null> =>
    db.transaction((tx) => loadState(tx, actor, id), { readOnly: true }),

  /**
   * The values and errors of the live cells that changed after values version `since`, for a
   * client that has `since` already. No cells when nothing changed since. Null when there is no
   * such workbook in the actor's workspace, or it is deleted.
   */
  loadWorkbookValues: async (
    actor: Actor,
    id: WorkbookId,
    since: number,
  ): Promise<WorkbookValues | null> =>
    db.transaction(
      async (tx): Promise<WorkbookValues | null> => {
        const [raw] = await tx.query(sql`
          SELECT w.revision, w.values_version FROM workbooks w
          WHERE w.id = ${id} AND w.workspace_id = ${actor.workspaceId}
            AND w.deleted_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}`);
        if (raw === undefined) return null;
        const header = RevisionRow.parse(raw);
        if (header.values_version <= since) {
          return { valuesVersion: header.values_version, revision: header.revision, cells: [] };
        }
        const states = await runStatesSince(tx, actor, id, since);
        const state = await loadState(tx, actor, id);
        if (state === null) return null;
        const values = new Map<string, CellValue>();
        for (const table of state.workbook.tables) {
          for (const cell of table.cells) values.set(cell.id, cell.value);
        }
        const cells: ServerCellState[] = [];
        for (const run of states) {
          const value = values.get(run.cellId);
          if (value === undefined) continue;
          cells.push({
            cellId: run.cellId,
            value,
            errors: run.errors.map((code) => CellErrorCode.parse(code)),
            unavailableSince:
              run.unavailableSince === null ? null : run.unavailableSince.toISOString(),
          });
        }
        cells.sort((a, b) => (a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : 0));
        return {
          valuesVersion: state.valuesVersion,
          revision: state.workbook.revision,
          cells,
        };
      },
      { readOnly: true },
    ),

  /**
   * Saves `next` over `previous` (the version the change was made on), writing only the parts
   * that differ, in one transaction. Optimistic concurrency: refused with `conflict` unless the
   * stored revision is still `previous.revision`. The stored revision becomes `next.revision`:
   * user and structural changes increase it by one, worker value updates keep it.
   * When the stored data format is older than `next.schemaVersion` (the workbook was upgraded
   * on load), every part is written again, so nothing stays in the old format.
   * Admins only (members edit through drafts; viewers never write). Deleted workbooks are not
   * found.
   */
  saveWorkbookParts: async (
    actor: Actor,
    previous: Workbook,
    next: Workbook,
    options: SaveOptions = {},
  ): Promise<SaveWorkbookResult> => {
    if (previous.id !== next.id) throw new RangeError('previous and next are different workbooks');
    if (next.revision !== previous.revision && next.revision !== previous.revision + 1) {
      throw new RangeError('next.revision must equal previous.revision or previous.revision + 1');
    }
    const operations = options.operations ?? [];
    if (operations.length > 0 && next.revision !== previous.revision + 1) {
      throw new RangeError('logged operations need a new revision');
    }
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    const previousParts = splitWorkbook(previous);
    const nextParts = splitWorkbook(next);
    const diffed = diffParts(previousParts, nextParts);
    const id = next.id;
    const blocks = next.customBlocks ?? null;
    const expected = options.valuesVersion ?? null;

    const merge = options.merge ?? null;
    if (merge !== null && operations.length === 0) {
      throw new RangeError('a merge logs the operations it applies');
    }
    const rollback = options.rollback ?? null;
    if (rollback !== null && (operations.length === 0 || merge !== null)) {
      throw new RangeError('a rollback logs the operations it applies, and is not a merge');
    }

    return db.transaction(async (tx): Promise<SaveWorkbookResult> => {
      // A merged draft must still be submitted; its row stays locked until commit, so it is
      // decided only once. Checked before anything is written.
      let origin: LogOrigin | null = null;
      if (merge !== null) {
        const [draftRaw] = await tx.query(sql`
          SELECT b.author_id, b.name FROM branches b
          WHERE b.workspace_id = ${actor.workspaceId} AND b.id = ${merge.branchId}
            AND b.workbook_id = ${id} AND b.status = 'submitted'
            AND ${actorIsMember(actor, ADMIN_ROLES)}
          FOR UPDATE OF b`);
        if (draftRaw === undefined) return { status: 'draft_changed' };
        const draft = MergedDraftRow.parse(draftRaw);
        origin = { authorId: draft.author_id, branchId: merge.branchId, branchName: draft.name };
      }
      // Checks the revision (and the values version, when given), ownership and role, and locks
      // the workbook row until commit. The header row is small, so it is always written;
      // `stored` is the row as it was before this statement, which tells whether the stored
      // data format was older.
      const updated = await tx.query(sql`
        UPDATE workbooks w
        SET revision = ${next.revision}, updated_at = now(), name = ${next.name},
          custom_blocks = ${blocks === null ? null : jsonb(blocks)}::jsonb,
          schema_version = ${next.schemaVersion}
        FROM (
          SELECT o.schema_version FROM workbooks o
          WHERE o.id = ${id} AND o.workspace_id = ${actor.workspaceId}
        ) AS stored
        WHERE w.id = ${id} AND w.workspace_id = ${actor.workspaceId} AND w.deleted_at IS NULL
          AND w.revision = ${previous.revision}
          AND (${expected}::integer IS NULL OR w.values_version = ${expected}::integer)
          AND ${actorIsMember(actor, ADMIN_ROLES)}
        RETURNING stored.schema_version, w.values_version`);
      if (updated.length === 0) {
        const [raw] = await tx.query(sql`
          SELECT w.revision, w.values_version FROM workbooks w
          WHERE w.id = ${id} AND w.workspace_id = ${actor.workspaceId} AND w.deleted_at IS NULL
            AND ${actorIsMember(actor, ANY_ROLE)}`);
        if (raw === undefined) return { status: 'not_found' };
        const stored = RevisionRow.parse(raw);
        if (stored.revision !== previous.revision) {
          return { status: 'conflict', revision: stored.revision };
        }
        if (expected !== null && stored.values_version !== expected) {
          return { status: 'values_changed', valuesVersion: stored.values_version };
        }
        // Same versions but refused: the member's role in the database is no longer admin.
        return { status: 'forbidden' };
      }
      const [row] = updated;
      const saved = SavedRow.parse(row);
      const changes =
        saved.schema_version < next.schemaVersion ? rewriteParts(previousParts, nextParts) : diffed;
      const written = await writeParts(tx, actor, id, changes);
      const valuesVersion = await recordValueChanges(
        tx,
        actor,
        previous,
        next,
        saved.values_version,
        options.cells ?? [],
        true,
      );
      await appendOperationLog(tx, actor, id, next.revision, operations, origin, rollback);
      if (merge !== null) {
        const approved = await tx.query(sql`
          UPDATE branches b
          SET status = 'approved', decided_at = now(), decided_by = ${actor.userId},
            note = ${merge.note}, merged_revision = ${next.revision}, updated_at = now()
          WHERE b.workspace_id = ${actor.workspaceId} AND b.id = ${merge.branchId}
            AND b.status = 'submitted' AND ${actorIsMember(actor, ADMIN_ROLES)}
          RETURNING b.id`);
        if (approved.length !== 1) throw new Error('the merged draft could not be approved');
      }
      return {
        status: 'saved',
        revision: next.revision,
        valuesVersion,
        written: { header: changes.header, ...written },
      };
    });
  },

  /**
   * Soft delete: hides the workbook from every method here (its rows stay). Admins only.
   * Deleting a deleted workbook is `not_found`.
   */
  deleteWorkbook: async (actor: Actor, id: WorkbookId): Promise<DeleteWorkbookResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    return db.transaction(async (tx): Promise<DeleteWorkbookResult> => {
      const deleted = await tx.query(sql`
        UPDATE workbooks w
        SET deleted_at = now(), deleted_by = ${actor.userId}
        WHERE w.id = ${id} AND w.workspace_id = ${actor.workspaceId} AND w.deleted_at IS NULL
          AND ${actorIsMember(actor, ADMIN_ROLES)}
        RETURNING w.id`);
      if (deleted.length > 0) return { status: 'deleted' };
      const [raw] = await tx.query(sql`
        SELECT w.revision FROM workbooks w
        WHERE w.id = ${id} AND w.workspace_id = ${actor.workspaceId} AND w.deleted_at IS NULL
          AND ${actorIsMember(actor, ANY_ROLE)}`);
      // Visible but not deleted: the member's role in the database is no longer admin.
      return raw === undefined ? { status: 'not_found' } : { status: 'forbidden' };
    });
  },
});

export type WorkbookRepository = ReturnType<typeof createWorkbookRepository>;
