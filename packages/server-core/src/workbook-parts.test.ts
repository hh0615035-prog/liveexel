import { valueChunkRows, Workbook, type Cell, type Table } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { SEED_WORKBOOK } from './seed.js';
import {
  assembleWorkbook,
  diffParts,
  inStoredOrder,
  isEmptyChange,
  rewriteParts,
  splitWorkbook,
  stableJson,
  StoredWorkbookError,
  WorkbookShapeError,
  type StoredWorkbook,
  type WorkbookParts,
} from './workbook-parts.js';

const number = (value: string) => ({ type: 'number', value }) as const;

/** One table with `rows` rows and one number column; a cell on every `every`-th row. */
const bigWorkbook = (rows: number, every = 1): Workbook =>
  Workbook.parse({
    id: 'big',
    workspaceId: 'ws',
    name: 'Big',
    schemaVersion: 1,
    revision: 0,
    tables: [
      {
        id: 't',
        name: 'T',
        position: { x: 0, y: 0 },
        size: { width: 100, height: 100 },
        columns: [{ id: 'c', name: 'C', type: 'number', width: 80 }],
        rows: Array.from({ length: rows }, (_, i) => ({ id: `r${String(i)}` })),
        cells: Array.from({ length: Math.ceil(rows / every) }, (_, k) => ({
          id: `cell${String(k * every)}`,
          rowId: `r${String(k * every)}`,
          columnId: 'c',
          value: number(String(k * every)),
        })),
      },
    ],
  });

/** What the database would hand back for these parts (jsonb round trip included). */
const toStored = (parts: WorkbookParts, workspaceId = 'ws'): StoredWorkbook =>
  structuredClone({
    header: {
      id: parts.header.id,
      workspaceId,
      name: parts.header.name,
      schemaVersion: parts.header.schemaVersion,
      revision: 0,
      customBlocks: parts.header.customBlocks === null ? null : [...parts.header.customBlocks],
    },
    tables: parts.tables.map((t) => ({
      id: t.id,
      name: t.name,
      position: t.position,
      size: t.size,
      columns: [...t.columns],
      rows: [...t.rows],
      merges: t.merges === null ? null : [...t.merges],
    })),
    chunks: parts.chunks.map((c) => ({
      tableId: c.tableId,
      columnId: c.columnId,
      chunkIndex: c.chunkIndex,
      cells: [...c.cells],
    })),
    schemas: parts.schemas.map((s) => ({
      tableId: s.tableId,
      cellId: s.cellId,
      schema: s.schema,
      settings: s.settings,
    })),
  });

const roundTrip = (workbook: Workbook): unknown =>
  Workbook.parse(
    assembleWorkbook(toStored(splitWorkbook(workbook), workbook.workspaceId)),
  ) satisfies Workbook;

const withTable = (workbook: Workbook, index: number, change: (t: Table) => Table): Workbook => ({
  ...workbook,
  tables: workbook.tables.map((t, i) => (i === index ? change(t) : t)),
});

const withCell = (workbook: Workbook, cellId: string, change: (c: Cell) => Cell): Workbook => ({
  ...workbook,
  tables: workbook.tables.map((t) => ({
    ...t,
    cells: t.cells.map((c) => (c.id === cellId ? change(c) : c)),
  })),
});

describe('splitWorkbook', () => {
  it('stores the sample as one chunk per column, schemas only for live cells', () => {
    const parts = splitWorkbook(SEED_WORKBOOK);
    expect(parts.tables.map((t) => [t.id, t.sortOrder])).toEqual([
      ['prices', 0],
      ['order', 1],
    ]);
    expect(parts.chunks.map((c) => `${c.tableId}/${c.columnId}/${String(c.chunkIndex)}`)).toEqual([
      'prices/prices-item/0',
      'prices/prices-unit/0',
      'order/order-item/0',
      'order/order-quantity/0',
      'order/order-total/0',
    ]);
    const cellCount = SEED_WORKBOOK.tables.reduce((n, t) => n + t.cells.length, 0);
    expect(parts.chunks.length).toBeLessThan(cellCount);
    const live = SEED_WORKBOOK.tables.flatMap((t) => t.cells).filter((c) => c.schema);
    expect(parts.schemas.map((s) => s.cellId)).toEqual(live.map((c) => c.id));
    expect(parts.header).toEqual({
      id: SEED_WORKBOOK.id,
      name: SEED_WORKBOOK.name,
      schemaVersion: 1,
      customBlocks: null,
    });
  });

  it(`chunks a column every ${String(valueChunkRows)} rows`, () => {
    const parts = splitWorkbook(bigWorkbook(2500));
    expect(parts.chunks.map((c) => [c.chunkIndex, c.cells.length])).toEqual([
      [0, 1000],
      [1, 1000],
      [2, 500],
    ]);
    expect(parts.chunks[1]?.cells[0]).toEqual({ id: 'cell1000', value: number('1000') });
    expect(parts.chunks[2]?.cells[499]).toEqual({ id: 'cell2499', value: number('2499') });
  });

  it('fills gaps with null, leaves out trailing gaps and chunks without cells', () => {
    const parts = splitWorkbook(bigWorkbook(2500, 700));
    // cells on rows 0, 700, 1400, 2100
    expect(parts.chunks.map((c) => [c.chunkIndex, c.cells.length])).toEqual([
      [0, 701],
      [1, 401],
      [2, 101],
    ]);
    expect(parts.chunks[0]?.cells.filter((c) => c !== null)).toHaveLength(2);
    expect(parts.chunks[0]?.cells[1]).toBeNull();
    const sparse = splitWorkbook(bigWorkbook(2500, 2400));
    expect(sparse.chunks.map((c) => c.chunkIndex)).toEqual([0, 2]);
  });

  it('keeps style in the chunk, settings with the schema (or in the chunk without one)', () => {
    const settings = {
      paused: false,
      triggerOnDependencyChange: true,
      webhookTrigger: false,
      historyEnabled: true,
    };
    const styled = withCell(SEED_WORKBOOK, 'prices-unit-1', (c) => ({
      ...c,
      style: { bold: true },
      settings,
    }));
    const live = withCell(styled, 'order-total-1', (c) => ({ ...c, settings }));
    const parts = splitWorkbook(live);
    const pricesUnit = parts.chunks.find((c) => c.columnId === 'prices-unit');
    expect(pricesUnit?.cells[0]).toMatchObject({ style: { bold: true }, settings });
    const total = parts.chunks.find((c) => c.columnId === 'order-total');
    expect(total?.cells[0]).not.toHaveProperty('settings');
    expect(parts.schemas.find((s) => s.cellId === 'order-total-1')?.settings).toEqual(settings);
    expect(parts.schemas.find((s) => s.cellId === 'order-total-2')?.settings).toBeNull();
  });

  it('refuses a cell outside its table grid', () => {
    const orphan = withCell(SEED_WORKBOOK, 'prices-item-1', (c) => ({
      ...c,
      rowId: 'nowhere' as Cell['rowId'],
    }));
    expect(() => splitWorkbook(orphan)).toThrow(WorkbookShapeError);
    const badColumn = withCell(SEED_WORKBOOK, 'prices-item-1', (c) => ({
      ...c,
      columnId: 'nowhere' as Cell['columnId'],
    }));
    expect(() => splitWorkbook(badColumn)).toThrow(WorkbookShapeError);
  });

  it('refuses two cells in one grid position', () => {
    const twice = withTable(SEED_WORKBOOK, 0, (t) => {
      const [first] = t.cells;
      if (first === undefined) throw new Error('fixture has cells');
      return { ...t, cells: [...t.cells, { ...first, id: 'copy' as Cell['id'] }] };
    });
    expect(() => splitWorkbook(twice)).toThrow(WorkbookShapeError);
  });
});

describe('assembleWorkbook', () => {
  it('rebuilds the sample workbook exactly (cells in row, then column order)', () => {
    expect(roundTrip(SEED_WORKBOOK)).toEqual(inStoredOrder(SEED_WORKBOOK));
  });

  it('rebuilds big, sparse, styled, merged workbooks with custom blocks', () => {
    expect(roundTrip(bigWorkbook(2500))).toEqual(bigWorkbook(2500));
    expect(roundTrip(bigWorkbook(2500, 700))).toEqual(bigWorkbook(2500, 700));
    const merged = Workbook.parse({
      ...SEED_WORKBOOK,
      tables: SEED_WORKBOOK.tables.map((t, i) =>
        i === 0
          ? {
              ...t,
              merges: [
                {
                  topRowId: 'prices-r3',
                  leftColumnId: 'prices-item',
                  bottomRowId: 'prices-r3',
                  rightColumnId: 'prices-unit',
                },
              ],
            }
          : t,
      ),
      customBlocks: [],
    });
    const rich = withCell(merged, 'prices-item-2', (c) => ({ ...c, style: { italic: true } }));
    expect(roundTrip(rich)).toEqual(inStoredOrder(rich));
  });

  it('refuses parts that do not fit together', () => {
    const stored = toStored(splitWorkbook(SEED_WORKBOOK));
    const [firstChunk, ...otherChunks] = stored.chunks;
    if (firstChunk === undefined) throw new Error('fixture has chunks');

    const unknownColumn = { ...stored, chunks: [{ ...firstChunk, columnId: 'gone' }] };
    expect(() => assembleWorkbook(unknownColumn)).toThrow(StoredWorkbookError);

    const pastRows = { ...stored, chunks: [{ ...firstChunk, chunkIndex: 5 }, ...otherChunks] };
    expect(() => assembleWorkbook(pastRows)).toThrow(StoredWorkbookError);

    const garbage = { ...stored, chunks: [{ ...firstChunk, cells: [42] }] };
    expect(() => assembleWorkbook(garbage)).toThrow(StoredWorkbookError);

    const badRow = { ...stored, tables: stored.tables.map((t) => ({ ...t, rows: [{}] })) };
    expect(() => assembleWorkbook(badRow)).toThrow(StoredWorkbookError);

    const lostSchema = {
      ...stored,
      schemas: [
        ...stored.schemas,
        { tableId: 'order', cellId: 'gone', schema: {}, settings: null },
      ],
    };
    expect(() => assembleWorkbook(lostSchema)).toThrow(StoredWorkbookError);
  });
});

describe('diffParts', () => {
  const base = splitWorkbook(SEED_WORKBOOK);

  it('writes everything for a new workbook', () => {
    const changes = diffParts(null, base);
    expect(changes.header).toBe(true);
    expect(changes.upsertTables).toHaveLength(2);
    expect(changes.upsertChunks).toHaveLength(base.chunks.length);
    expect(changes.upsertSchemas).toHaveLength(base.schemas.length);
  });

  it('writes nothing when nothing changed (also with another key order)', () => {
    const reordered = splitWorkbook(
      withCell(SEED_WORKBOOK, 'prices-unit-1', (c) =>
        c.value.type === 'currency'
          ? {
              ...c,
              value: { currency: c.value.currency, amount: c.value.amount, type: 'currency' },
            }
          : c,
      ),
    );
    expect(isEmptyChange(diffParts(base, base))).toBe(true);
    expect(isEmptyChange(diffParts(base, reordered))).toBe(true);
  });

  it('writes only the chunk of a changed value', () => {
    const next = splitWorkbook(
      withCell(SEED_WORKBOOK, 'prices-item-1', (c) => ({
        ...c,
        value: { type: 'text', value: 'Renamed' },
      })),
    );
    const changes = diffParts(base, next);
    expect(changes.header).toBe(false);
    expect(changes.upsertTables).toEqual([]);
    expect(changes.upsertChunks.map((c) => c.columnId)).toEqual(['prices-item']);
    expect(changes.upsertSchemas).toEqual([]);
  });

  it('writes only the touched chunk of a big column', () => {
    const before = splitWorkbook(bigWorkbook(2500));
    const after = splitWorkbook(
      withCell(bigWorkbook(2500), 'cell1500', (c) => ({ ...c, value: number('-1') })),
    );
    expect(diffParts(before, after).upsertChunks.map((c) => c.chunkIndex)).toEqual([1]);
  });

  it('writes the header for a rename or new custom blocks, the table for layout', () => {
    expect(diffParts(base, splitWorkbook({ ...SEED_WORKBOOK, name: 'New' })).header).toBe(true);
    expect(diffParts(base, splitWorkbook({ ...SEED_WORKBOOK, customBlocks: [] })).header).toBe(
      true,
    );
    const moved = diffParts(
      base,
      splitWorkbook(withTable(SEED_WORKBOOK, 1, (t) => ({ ...t, position: { x: 1, y: 2 } }))),
    );
    expect(moved.upsertTables.map((t) => t.id)).toEqual(['order']);
    expect(moved.upsertChunks).toEqual([]);
  });

  it('writes the schema of a changed schema, deletes a removed one and its emptied chunk', () => {
    const withoutSchema = withCell(SEED_WORKBOOK, 'order-total-4', (c) => {
      const rest: Cell = { ...c };
      delete rest.schema;
      return rest;
    });
    const changes = diffParts(base, splitWorkbook(withoutSchema));
    expect(changes.deleteSchemas).toEqual([{ tableId: 'order', cellId: 'order-total-4' }]);
    expect(changes.upsertSchemas).toEqual([]);
    expect(changes.upsertChunks).toEqual([]);

    const withoutColumnCells = withTable(SEED_WORKBOOK, 0, (t) => ({
      ...t,
      cells: t.cells.filter((c) => c.columnId !== 'prices-unit'),
    }));
    expect(diffParts(base, splitWorkbook(withoutColumnCells)).deleteChunks).toEqual([
      { tableId: 'prices', columnId: 'prices-unit', chunkIndex: 0 },
    ]);
  });

  it('deletes a removed table without listing its chunks and schemas (they cascade)', () => {
    const next = splitWorkbook({ ...SEED_WORKBOOK, tables: SEED_WORKBOOK.tables.slice(0, 1) });
    const changes = diffParts(base, next);
    expect(changes.deleteTables).toEqual(['order']);
    expect(changes.deleteChunks).toEqual([]);
    expect(changes.deleteSchemas).toEqual([]);
    expect(changes.upsertTables).toEqual([]);
  });
});

describe('rewriteParts', () => {
  const base = splitWorkbook(SEED_WORKBOOK);

  it('rewrites every part of the new workbook, even unchanged ones', () => {
    const changes = rewriteParts(base, base);
    expect(changes.header).toBe(true);
    expect(changes.upsertTables).toHaveLength(base.tables.length);
    expect(changes.upsertChunks).toHaveLength(base.chunks.length);
    expect(changes.upsertSchemas).toHaveLength(base.schemas.length);
    expect(changes.deleteTables).toEqual([]);
    expect(changes.deleteChunks).toEqual([]);
    expect(changes.deleteSchemas).toEqual([]);
  });

  it('still deletes the parts that are gone', () => {
    const next = splitWorkbook({ ...SEED_WORKBOOK, tables: SEED_WORKBOOK.tables.slice(0, 1) });
    const changes = rewriteParts(base, next);
    expect(changes.deleteTables).toEqual(['order']);
    expect(changes.upsertTables.map((t) => t.id)).toEqual(['prices']);
  });
});

describe('stableJson', () => {
  it('ignores object key order but keeps array order', () => {
    expect(stableJson({ b: 1, a: { d: 2, c: [3, 1] } })).toBe(
      stableJson({ a: { c: [3, 1], d: 2 }, b: 1 }),
    );
    expect(stableJson([1, 2])).not.toBe(stableJson([2, 1]));
  });
});
