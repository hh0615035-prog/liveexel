/**
 * How a workbook is stored: split into parts, so a save writes back only the parts that changed.
 *
 * - header: one `workbooks` row (name, schema version, revision, custom blocks);
 * - tables: one `tables` row per table (layout, columns, rows, merges; no cells);
 * - value chunks: one `value_chunks` row per column and run of `valueChunkRows` rows, holding the
 *   cells as a jsonb array indexed by row position (never one database row per cell);
 * - cell schemas: one `cell_schemas` row per cell that has a schema, with its settings.
 *
 * Every function here is pure.
 */
import {
  valueChunkRows,
  type CanvasPosition,
  type CanvasSize,
  type CellId,
  type CellSchema,
  type CellSettings,
  type CellStyle,
  type CellValue,
  type Column,
  type ColumnId,
  type CustomBlock,
  type MergedRange,
  type Row,
  type RowId,
  type TableId,
  type Workbook,
  type WorkbookId,
} from '@livetables/contracts';
import { z } from 'zod';

/** The workbook's own fields. `revision` is written on every save, so it is not compared. */
export interface HeaderPart {
  readonly id: WorkbookId;
  readonly name: string;
  readonly schemaVersion: number;
  readonly customBlocks: readonly CustomBlock[] | null;
}

/** A table without its cells. `sortOrder` is its position in `Workbook.tables`. */
export interface TablePart {
  readonly id: TableId;
  readonly sortOrder: number;
  readonly name: string;
  readonly position: CanvasPosition;
  readonly size: CanvasSize;
  readonly columns: readonly Column[];
  readonly rows: readonly Row[];
  readonly merges: readonly MergedRange[] | null;
}

/** One cell inside a value chunk. Settings live here only for cells without a schema. */
export interface ChunkEntry {
  readonly id: CellId;
  readonly value: CellValue;
  readonly style?: CellStyle;
  readonly settings?: CellSettings;
}

/** Cells of one column for rows `chunkIndex * valueChunkRows` onwards (null: no cell there). */
export interface ValueChunkPart {
  readonly tableId: TableId;
  readonly columnId: ColumnId;
  readonly chunkIndex: number;
  /** Indexed by row position within the chunk; trailing positions without a cell are left out. */
  readonly cells: readonly (ChunkEntry | null)[];
}

/** A cell's schema and settings, stored only for cells that have a schema. */
export interface CellSchemaPart {
  readonly tableId: TableId;
  readonly cellId: CellId;
  readonly rowId: RowId;
  readonly columnId: ColumnId;
  readonly schema: CellSchema;
  readonly settings: CellSettings | null;
}

export interface WorkbookParts {
  readonly header: HeaderPart;
  readonly tables: readonly TablePart[];
  readonly chunks: readonly ValueChunkPart[];
  readonly schemas: readonly CellSchemaPart[];
}

/** The workbook cannot be stored as given (a cell outside its table's grid, or two in one spot). */
export class WorkbookShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkbookShapeError';
  }
}

/** Stored parts that do not fit together (data written by something other than server-core). */
export class StoredWorkbookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoredWorkbookError';
  }
}

const NUL = '\u0000';
const chunkKey = (tableId: string, columnId: string, chunkIndex: number): string =>
  `${tableId}${NUL}${columnId}${NUL}${String(chunkIndex)}`;
const schemaKey = (tableId: string, cellId: string): string => `${tableId}${NUL}${cellId}`;

/** Splits a workbook into the parts it is stored as. */
export const splitWorkbook = (workbook: Workbook): WorkbookParts => {
  const chunks: ValueChunkPart[] = [];
  const schemas: CellSchemaPart[] = [];

  const tables = workbook.tables.map((table, sortOrder): TablePart => {
    const rowIndex = new Map(table.rows.map((row, index) => [row.id, index]));
    const columnIds = table.columns.map((column) => column.id);
    const knownColumns = new Set(columnIds);
    /** column id -> chunk index -> cells of that chunk (sparse) */
    const byColumn = new Map<ColumnId, Map<number, (ChunkEntry | null)[]>>();
    const taken = new Set<string>();

    for (const cell of table.cells) {
      const index = rowIndex.get(cell.rowId);
      if (index === undefined || !knownColumns.has(cell.columnId)) {
        throw new WorkbookShapeError(`Cell ${cell.id} of table ${table.id} is outside the grid`);
      }
      const spot = `${cell.rowId}${NUL}${cell.columnId}`;
      if (taken.has(spot)) {
        throw new WorkbookShapeError(`Two cells of table ${table.id} share one grid position`);
      }
      taken.add(spot);

      const entry: ChunkEntry = {
        id: cell.id,
        value: cell.value,
        ...(cell.style === undefined ? {} : { style: cell.style }),
        ...(cell.settings === undefined || cell.schema !== undefined
          ? {}
          : { settings: cell.settings }),
      };
      const columnChunks = byColumn.get(cell.columnId) ?? new Map<number, (ChunkEntry | null)[]>();
      byColumn.set(cell.columnId, columnChunks);
      const chunkIndex = Math.floor(index / valueChunkRows);
      const cells = columnChunks.get(chunkIndex) ?? [];
      columnChunks.set(chunkIndex, cells);
      cells[index % valueChunkRows] = entry;

      if (cell.schema !== undefined) {
        schemas.push({
          tableId: table.id,
          cellId: cell.id,
          rowId: cell.rowId,
          columnId: cell.columnId,
          schema: cell.schema,
          settings: cell.settings ?? null,
        });
      }
    }

    for (const columnId of columnIds) {
      const columnChunks = byColumn.get(columnId);
      if (columnChunks === undefined) continue;
      for (const chunkIndex of [...columnChunks.keys()].sort((a, b) => a - b)) {
        const sparse = columnChunks.get(chunkIndex) ?? [];
        // Array.from turns the holes of the sparse array into explicit nulls.
        const cells = Array.from(sparse, (entry) => entry ?? null);
        chunks.push({ tableId: table.id, columnId, chunkIndex, cells });
      }
    }

    return {
      id: table.id,
      sortOrder,
      name: table.name,
      position: table.position,
      size: table.size,
      columns: table.columns,
      rows: table.rows,
      merges: table.merges ?? null,
    };
  });

  return {
    header: {
      id: workbook.id,
      name: workbook.name,
      schemaVersion: workbook.schemaVersion,
      customBlocks: workbook.customBlocks ?? null,
    },
    tables,
    chunks,
    schemas,
  };
};

/** JSON with object keys sorted, so equal values compare equal whatever their key order. */
export const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );

export interface ChunkKey {
  readonly tableId: TableId;
  readonly columnId: ColumnId;
  readonly chunkIndex: number;
}

export interface SchemaKey {
  readonly tableId: TableId;
  readonly cellId: CellId;
}

/** What a save must write: only the parts that differ between two versions of a workbook. */
export interface PartChanges {
  readonly header: boolean;
  readonly upsertTables: readonly TablePart[];
  /** Deleting a table also deletes its value chunks and cell schemas (ON DELETE CASCADE). */
  readonly deleteTables: readonly TableId[];
  readonly upsertChunks: readonly ValueChunkPart[];
  readonly deleteChunks: readonly ChunkKey[];
  readonly upsertSchemas: readonly CellSchemaPart[];
  readonly deleteSchemas: readonly SchemaKey[];
}

/** Parts of `next` that are new or differ from `previous`, and parts of `previous` that are gone. */
export const diffParts = (previous: WorkbookParts | null, next: WorkbookParts): PartChanges => {
  const changed = <T>(before: T | undefined, after: T): boolean =>
    before === undefined || stableJson(before) !== stableJson(after);

  const oldTables = new Map(previous?.tables.map((table) => [table.id, table]));
  const newTableIds = new Set(next.tables.map((table) => table.id));
  const deleteTables = [...oldTables.keys()].filter((id) => !newTableIds.has(id));
  const deleted = new Set<string>(deleteTables);

  const oldChunks = new Map(
    previous?.chunks.map((c) => [chunkKey(c.tableId, c.columnId, c.chunkIndex), c]),
  );
  const newChunkKeys = new Set(
    next.chunks.map((c) => chunkKey(c.tableId, c.columnId, c.chunkIndex)),
  );
  const oldSchemas = new Map(previous?.schemas.map((s) => [schemaKey(s.tableId, s.cellId), s]));
  const newSchemaKeys = new Set(next.schemas.map((s) => schemaKey(s.tableId, s.cellId)));

  return {
    header: previous === null || changed(previous.header, next.header),
    upsertTables: next.tables.filter((table) => changed(oldTables.get(table.id), table)),
    deleteTables,
    upsertChunks: next.chunks.filter((c) =>
      changed(oldChunks.get(chunkKey(c.tableId, c.columnId, c.chunkIndex)), c),
    ),
    deleteChunks: [...oldChunks.entries()]
      .filter(([key, c]) => !newChunkKeys.has(key) && !deleted.has(c.tableId))
      .map(([, c]) => ({ tableId: c.tableId, columnId: c.columnId, chunkIndex: c.chunkIndex })),
    upsertSchemas: next.schemas.filter((s) =>
      changed(oldSchemas.get(schemaKey(s.tableId, s.cellId)), s),
    ),
    deleteSchemas: [...oldSchemas.entries()]
      .filter(([key, s]) => !newSchemaKeys.has(key) && !deleted.has(s.tableId))
      .map(([, s]) => ({ tableId: s.tableId, cellId: s.cellId })),
  };
};

/**
 * Every part of `next` rewritten (and the parts of `previous` that are gone deleted). Used when
 * the stored workbook had an older data format: it was upgraded on load, so the parts it did not
 * change are still stored in the old format and must be written again in the new one.
 */
export const rewriteParts = (previous: WorkbookParts, next: WorkbookParts): PartChanges => {
  const all = diffParts(null, next);
  const gone = diffParts(previous, next);
  return {
    header: true,
    upsertTables: all.upsertTables,
    deleteTables: gone.deleteTables,
    upsertChunks: all.upsertChunks,
    deleteChunks: gone.deleteChunks,
    upsertSchemas: all.upsertSchemas,
    deleteSchemas: gone.deleteSchemas,
  };
};

/** Whether a save would write nothing but the revision. */
export const isEmptyChange = (changes: PartChanges): boolean =>
  !changes.header &&
  changes.upsertTables.length === 0 &&
  changes.deleteTables.length === 0 &&
  changes.upsertChunks.length === 0 &&
  changes.deleteChunks.length === 0 &&
  changes.upsertSchemas.length === 0 &&
  changes.deleteSchemas.length === 0;

// ---------------------------------------------------------------------------------------------
// Assembling: stored rows -> a workbook-shaped object of the stored format version. The caller
// migrates it to the current version and validates it with the contracts' Workbook schema, so
// nothing here trusts the stored content beyond what it needs to put the parts together.

export interface StoredHeader {
  readonly id: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly schemaVersion: number;
  readonly revision: number;
  readonly customBlocks: readonly unknown[] | null;
}

export interface StoredTable {
  readonly id: string;
  readonly name: string;
  readonly position: unknown;
  readonly size: unknown;
  readonly columns: readonly unknown[];
  readonly rows: readonly unknown[];
  readonly merges: readonly unknown[] | null;
}

export interface StoredChunk {
  readonly tableId: string;
  readonly columnId: string;
  readonly chunkIndex: number;
  readonly cells: readonly unknown[];
}

export interface StoredSchema {
  readonly tableId: string;
  readonly cellId: string;
  readonly schema: unknown;
  readonly settings: unknown;
}

export interface StoredWorkbook {
  readonly header: StoredHeader;
  /** In `sort_order`. */
  readonly tables: readonly StoredTable[];
  readonly chunks: readonly StoredChunk[];
  readonly schemas: readonly StoredSchema[];
}

const RowWithId = z.looseObject({ id: z.string() });
const ColumnWithId = z.looseObject({ id: z.string() });
const StoredEntry = z.object({
  id: z.string(),
  value: z.unknown(),
  style: z.unknown().optional(),
  settings: z.unknown().optional(),
});

const parseStored = <T>(schema: z.ZodType<T>, value: unknown, what: string): T => {
  const result = schema.safeParse(value);
  if (!result.success) throw new StoredWorkbookError(`Stored ${what} is malformed`);
  return result.data;
};

/**
 * Puts stored parts back together into a workbook-shaped object (not yet validated). Cells come
 * out in row order, then column order.
 * @throws StoredWorkbookError when the parts do not fit together.
 */
export const assembleWorkbook = (stored: StoredWorkbook): Record<string, unknown> => {
  const chunksByTable = new Map<string, StoredChunk[]>();
  for (const chunk of stored.chunks) {
    const list = chunksByTable.get(chunk.tableId) ?? [];
    list.push(chunk);
    chunksByTable.set(chunk.tableId, list);
  }
  const schemasByCell = new Map(stored.schemas.map((s) => [schemaKey(s.tableId, s.cellId), s]));
  const used = new Set<string>();

  const tables = stored.tables.map((table) => {
    const rowIds = table.rows.map((row) => parseStored(RowWithId, row, 'row').id);
    const columnIds = table.columns.map((column) => parseStored(ColumnWithId, column, 'column').id);
    const columnOrder = new Map(columnIds.map((id, index) => [id, index]));

    const placed: { rowIndex: number; columnIndex: number; cell: Record<string, unknown> }[] = [];
    for (const chunk of chunksByTable.get(table.id) ?? []) {
      const columnIndex = columnOrder.get(chunk.columnId);
      if (columnIndex === undefined) {
        throw new StoredWorkbookError(`Value chunk of table ${table.id} has an unknown column`);
      }
      chunk.cells.forEach((raw, offset) => {
        if (raw === null) return;
        const entry = parseStored(StoredEntry, raw, 'cell');
        const rowIndex = chunk.chunkIndex * valueChunkRows + offset;
        const rowId = rowIds[rowIndex];
        if (rowId === undefined) {
          throw new StoredWorkbookError(`Value chunk of table ${table.id} goes past its rows`);
        }
        const key = schemaKey(table.id, entry.id);
        const schema = schemasByCell.get(key);
        if (schema !== undefined) used.add(key);
        const settings = schema === undefined ? entry.settings : schema.settings;
        placed.push({
          rowIndex,
          columnIndex,
          cell: {
            id: entry.id,
            rowId,
            columnId: chunk.columnId,
            value: entry.value,
            ...(schema === undefined ? {} : { schema: schema.schema }),
            ...(settings === undefined || settings === null ? {} : { settings }),
            ...(entry.style === undefined ? {} : { style: entry.style }),
          },
        });
      });
    }
    placed.sort((a, b) => a.rowIndex - b.rowIndex || a.columnIndex - b.columnIndex);

    return {
      id: table.id,
      name: table.name,
      position: table.position,
      size: table.size,
      columns: table.columns,
      rows: table.rows,
      cells: placed.map((p) => p.cell),
      ...(table.merges === null ? {} : { merges: table.merges }),
    };
  });

  if (used.size !== schemasByCell.size) {
    throw new StoredWorkbookError('A stored cell schema has no cell');
  }

  const { header } = stored;
  return {
    id: header.id,
    workspaceId: header.workspaceId,
    name: header.name,
    schemaVersion: header.schemaVersion,
    revision: header.revision,
    tables,
    ...(header.customBlocks === null ? {} : { customBlocks: header.customBlocks }),
  };
};

/** Cells of a workbook in the order `assembleWorkbook` returns them (row, then column order). */
export const inStoredOrder = (workbook: Workbook): Workbook => ({
  ...workbook,
  tables: workbook.tables.map((table) => {
    const rowOrder = new Map(table.rows.map((row, index) => [row.id, index]));
    const columnOrder = new Map(table.columns.map((column, index) => [column.id, index]));
    const position = (cell: { rowId: RowId; columnId: ColumnId }): [number, number] => [
      rowOrder.get(cell.rowId) ?? -1,
      columnOrder.get(cell.columnId) ?? -1,
    ];
    const cells = [...table.cells].sort((a, b) => {
      const [ra, ca] = position(a);
      const [rb, cb] = position(b);
      return ra - rb || ca - cb;
    });
    return { ...table, cells };
  }),
});
