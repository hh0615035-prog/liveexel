import {
  Cell,
  CellSchema,
  Column,
  CustomBlock,
  MergedRange,
  Row,
  Table,
  Workbook,
  type CellValue,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { diffWorkbooks, summarizeSchemaChange } from './diff.js';
import type { DiffEntry } from './types.js';

const num = (value: string): CellValue => ({ type: 'number', value });

const constant = (id: string, value: string) => ({
  id,
  kind: 'constant',
  kindVersion: 1,
  inputs: [],
  outputs: [{ key: 'value', type: 'number' }],
  config: { value: num(value) },
});

const comment = (id: string, text: string) => ({
  id,
  kind: 'comment',
  kindVersion: 1,
  inputs: [],
  outputs: [],
  config: { text },
});

const SETTINGS = {
  paused: false,
  triggerOnDependencyChange: true,
  webhookTrigger: false,
  historyEnabled: false,
};

const BLOCK = CustomBlock.parse({
  id: 'b1',
  name: 'Double',
  versions: [
    {
      version: 1,
      inputs: [],
      outputs: [{ key: 'value', type: 'number', source: { nodeId: 'n1', port: 'value' } }],
      body: { schemaVersion: 1, nodes: [constant('n1', '2')], edges: [] },
    },
  ],
});

const BASE = Workbook.parse({
  id: 'wb1',
  workspaceId: 'ws1',
  name: 'Shop',
  schemaVersion: 1,
  revision: 4,
  tables: [
    {
      id: 't1',
      name: 'Prices',
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      columns: [
        { id: 'k1', name: 'Item', type: 'text', width: 100 },
        { id: 'k2', name: 'Price', type: 'number', width: 100 },
      ],
      rows: [{ id: 'r1' }, { id: 'r2', name: 'Total' }, { id: 'r3' }],
      cells: [
        { id: 'c1', rowId: 'r1', columnId: 'k1', value: { type: 'text', value: 'Tea' } },
        { id: 'c2', rowId: 'r1', columnId: 'k2', value: num('1.50') },
        { id: 'c3', rowId: 'r2', columnId: 'k2', value: num('1.50'), settings: SETTINGS },
        { id: 'c4', rowId: 'r3', columnId: 'k1', value: { type: 'text', value: 'Gone' } },
      ],
    },
    {
      id: 't2',
      name: 'Old',
      position: { x: 500, y: 0 },
      size: { width: 200, height: 200 },
      columns: [{ id: 'q1', name: 'A', type: 'number', width: 80 }],
      rows: [{ id: 's1' }],
      cells: [{ id: 'd1', rowId: 's1', columnId: 'q1', value: num('7') }],
    },
  ],
  customBlocks: [BLOCK],
});

/** The same data with every object's keys in reverse order. */
const reversed = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(reversed);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, inner]) => [key, reversed(inner)]),
  );
};

/** A changed copy of BASE (the base itself is never touched). */
const draftOf = (change: (draft: Workbook) => void): Workbook => {
  const draft = structuredClone(BASE);
  change(draft);
  return Workbook.parse(draft);
};

const table = (workbook: Workbook, index: number) => {
  const found = workbook.tables[index];
  if (found === undefined) throw new Error(`no table ${String(index)}`);
  return found;
};

const cellOf = (workbook: Workbook, cellId: string) => {
  const found = workbook.tables.flatMap((each) => each.cells).find((cell) => cell.id === cellId);
  if (found === undefined) throw new Error(`no cell ${cellId}`);
  return found;
};

const keys = (entries: readonly DiffEntry[]): string[] => entries.map((entry) => entry.key);

/** Freezes a value and everything inside it, so any mutation throws. */
const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
};

describe('diffWorkbooks', () => {
  it('finds nothing between equal workbooks, whatever their key order', () => {
    expect(diffWorkbooks(BASE, structuredClone(BASE))).toEqual([]);
    expect(diffWorkbooks(BASE, Workbook.parse(reversed(BASE)))).toEqual([]);
  });

  it('ignores the revision and other workbook bookkeeping', () => {
    expect(diffWorkbooks(BASE, { ...BASE, revision: 9 })).toEqual([]);
  });

  it('reports a changed value with display names and canonical values', () => {
    const draft = draftOf((next) => {
      cellOf(next, 'c3').value = num('2.25');
    });
    expect(diffWorkbooks(BASE, draft)).toEqual([
      {
        key: 'value:t1:r2:k2',
        group: 'content',
        target: 'cell',
        aspect: 'value',
        change: 'changed',
        cell: {
          tableId: 't1',
          tableName: 'Prices',
          cellId: 'c3',
          columnId: 'k2',
          columnName: 'Price',
          rowId: 'r2',
          rowNumber: 2,
          rowName: 'Total',
        },
        before: num('1.50'),
        after: num('2.25'),
        computed: false,
      },
    ]);
  });

  it('treats an empty value and a missing cell alike', () => {
    const draft = draftOf((next) => {
      const prices = table(next, 0);
      prices.cells = prices.cells.filter((cell) => cell.id !== 'c1');
      prices.cells.push(
        Cell.parse({ id: 'c9', rowId: 'r2', columnId: 'k1', value: { type: 'empty' } }),
        Cell.parse({ id: 'c8', rowId: 'r3', columnId: 'k2', value: num('4') }),
      );
      cellOf(next, 'c2').value = { type: 'empty' };
    });
    const entries = diffWorkbooks(BASE, draft);
    expect(entries.map((entry) => [entry.key, entry.change])).toEqual([
      ['value:t1:r1:k1', 'removed'],
      ['value:t1:r1:k2', 'removed'],
      ['value:t1:r3:k2', 'added'],
    ]);
    expect(entries.map((entry) => ('before' in entry ? entry.before : undefined))).toEqual([
      { type: 'text', value: 'Tea' },
      num('1.50'),
      null,
    ]);
  });

  it('marks values of cells with a schema as computed', () => {
    const schema = CellSchema.parse({ schemaVersion: 1, nodes: [constant('n1', '3')], edges: [] });
    const draft = draftOf((next) => {
      const cell = cellOf(next, 'c2');
      cell.schema = schema;
      cell.value = num('3');
    });
    const entries = diffWorkbooks(BASE, draft);
    expect(keys(entries)).toEqual(['value:t1:r1:k2', 'schema:t1:r1:k2']);
    expect(entries[0]).toMatchObject({ aspect: 'value', computed: true });
    expect(entries[1]).toMatchObject({
      aspect: 'schema',
      change: 'added',
      before: null,
      after: schema,
      summary: { nodesAdded: 1, nodesRemoved: 0, nodesChanged: 0, edgesAdded: 0, edgesRemoved: 0 },
    });
  });

  it('lists the changed settings fields', () => {
    const draft = draftOf((next) => {
      cellOf(next, 'c3').settings = { ...SETTINGS, paused: true, historyEnabled: true };
      cellOf(next, 'c2').settings = SETTINGS;
    });
    const entries = diffWorkbooks(BASE, draft);
    expect(
      entries.map((entry) => [entry.key, entry.change, 'fields' in entry && entry.fields]),
    ).toEqual([
      [
        'settings:t1:r1:k2',
        'added',
        ['paused', 'triggerOnDependencyChange', 'webhookTrigger', 'historyEnabled'],
      ],
      ['settings:t1:r2:k2', 'changed', ['paused', 'historyEnabled']],
    ]);
  });

  it('keeps style changes in their own group, after content', () => {
    const draft = draftOf((next) => {
      cellOf(next, 'c1').style = { bold: true, textColor: '#112233' };
      cellOf(next, 'c2').style = {};
      cellOf(next, 'c3').value = num('9');
    });
    const entries = diffWorkbooks(BASE, draft);
    expect(entries.map((entry) => [entry.group, entry.key])).toEqual([
      ['content', 'value:t1:r2:k2'],
      ['style', 'style:t1:r1:k1'],
    ]);
    expect(entries[1]).toMatchObject({
      change: 'added',
      before: null,
      after: { bold: true, textColor: '#112233' },
      fields: ['textColor', 'bold'],
    });
  });

  it('reports structure without listing the cells of added or removed rows and columns', () => {
    const draft = draftOf((next) => {
      const prices = table(next, 0);
      prices.name = 'Price list';
      prices.columns.push(Column.parse({ id: 'k3', name: 'Stock', type: 'number', width: 90 }));
      prices.columns[1] = Column.parse({ id: 'k2', name: 'Price', type: 'currency', width: 120 });
      prices.rows = prices.rows.filter((row) => row.id !== 'r3');
      prices.rows[1] = Row.parse({ id: 'r2', name: 'Sum' });
      prices.cells = prices.cells.filter((cell) => cell.rowId !== 'r3');
      prices.cells.push(Cell.parse({ id: 'c7', rowId: 'r1', columnId: 'k3', value: num('5') }));
    });
    const entries = diffWorkbooks(BASE, draft);
    expect(entries).toEqual([
      {
        key: 'table:t1',
        group: 'structure',
        target: 'table',
        change: 'changed',
        table: { tableId: 't1', tableName: 'Price list' },
        fields: ['name'],
        before: { name: 'Prices', position: { x: 0, y: 0 }, size: { width: 400, height: 300 } },
        after: { name: 'Price list', position: { x: 0, y: 0 }, size: { width: 400, height: 300 } },
        cells: 0,
      },
      expect.objectContaining({
        key: 'column:t1:k2',
        change: 'changed',
        fields: ['type', 'width'],
        cells: 0,
      }) as DiffEntry,
      expect.objectContaining({
        key: 'column:t1:k3',
        change: 'added',
        fields: [],
        cells: 1,
      }) as DiffEntry,
      expect.objectContaining({
        key: 'row:t1:r2',
        change: 'changed',
        rowNumber: 2,
        fields: ['name'],
      }) as DiffEntry,
      expect.objectContaining({
        key: 'row:t1:r3',
        change: 'removed',
        rowNumber: 3,
        cells: 1,
      }) as DiffEntry,
    ]);
  });

  it('reports added and removed tables once, with their cell counts, after the draft tables', () => {
    const draft = draftOf((next) => {
      next.tables = [Table.parse({ ...table(next, 0), id: 't3', name: 'New' }), table(next, 0)];
    });
    const entries = diffWorkbooks(BASE, draft);
    expect(
      entries.map((entry) => [entry.key, entry.change, 'cells' in entry && entry.cells]),
    ).toEqual([
      ['table:t3', 'added', 4],
      ['table:t2', 'removed', 1],
    ]);
    expect(entries[1]).toMatchObject({ table: { tableId: 't2', tableName: 'Old' }, after: null });
  });

  it('reports merges as added or removed', () => {
    const range = { topRowId: 'r1', leftColumnId: 'k1', bottomRowId: 'r2', rightColumnId: 'k1' };
    const merged = draftOf((next) => {
      const prices = table(next, 0);
      prices.merges = [MergedRange.parse(range)];
      prices.cells = prices.cells.filter((cell) => cell.id !== 'c1');
    });
    const added = diffWorkbooks(BASE, merged);
    expect(keys(added)).toEqual(['merge:t1:r1:k1:r2:k1', 'value:t1:r1:k1']);
    expect(added[0]).toMatchObject({ change: 'added', range });
    expect(diffWorkbooks(merged, BASE)[0]).toMatchObject({ change: 'removed', range });
  });

  it('reports custom blocks after the cells of the content group', () => {
    const draft = draftOf((next) => {
      next.customBlocks = [
        { ...BLOCK, versions: [...BLOCK.versions, { ...BLOCK.versions[0]!, version: 2 }] },
        CustomBlock.parse({ ...BLOCK, id: 'b2', name: 'Triple' }),
      ];
      cellOf(next, 'c2').value = num('3');
    });
    const entries = diffWorkbooks(BASE, draft);
    expect(entries.map((entry) => [entry.key, entry.change])).toEqual([
      ['value:t1:r1:k2', 'changed'],
      ['block:b1', 'changed'],
      ['block:b2', 'added'],
    ]);
    expect(entries[1]).toMatchObject({ name: 'Double', versionsBefore: 1, versionsAfter: 2 });
    expect(diffWorkbooks(BASE, { ...BASE, customBlocks: [] })).toEqual([
      expect.objectContaining({
        key: 'block:b1',
        change: 'removed',
        versionsAfter: 0,
      }) as DiffEntry,
    ]);
  });

  it('orders the groups structure, content, style, and cells by row then column', () => {
    const draft = draftOf((next) => {
      cellOf(next, 'c3').style = { italic: true };
      cellOf(next, 'c3').value = num('8');
      cellOf(next, 'c1').value = { type: 'text', value: 'Coffee' };
      cellOf(next, 'c2').value = num('2');
      table(next, 1).name = 'Older';
    });
    expect(keys(diffWorkbooks(BASE, draft))).toEqual([
      'table:t2',
      'value:t1:r1:k1',
      'value:t1:r1:k2',
      'value:t1:r2:k2',
      'style:t1:r2:k2',
    ]);
  });

  it('never changes its inputs', () => {
    const base = deepFreeze(structuredClone(BASE));
    const draft = deepFreeze(
      draftOf((next) => {
        next.tables.reverse();
        cellOf(next, 'c1').style = { bold: true };
      }),
    );
    expect(() => diffWorkbooks(base, draft)).not.toThrow();
    expect(diffWorkbooks(base, draft)).toEqual(diffWorkbooks(base, draft));
  });
});

describe('summarizeSchemaChange', () => {
  const repeat = (id: string, body: unknown) => ({
    id,
    kind: 'repeat',
    kindVersion: 1,
    inputs: [],
    outputs: [{ key: 'value', type: 'any' }],
    config: { iterations: 2, body },
  });
  const edge = (from: string, to: string) => ({
    from: { nodeId: from, port: 'value' },
    to: { nodeId: to, port: 'value' },
  });

  it('counts nodes and edges, including repeat and map bodies', () => {
    const before = CellSchema.parse({
      schemaVersion: 1,
      nodes: [
        constant('n1', '1'),
        comment('n2', 'note'),
        repeat('n3', { schemaVersion: 1, nodes: [constant('m1', '1')], edges: [] }),
      ],
      edges: [edge('n1', 'n3')],
    });
    const after = CellSchema.parse({
      schemaVersion: 1,
      nodes: [
        constant('n1', '2'),
        repeat('n3', {
          schemaVersion: 1,
          nodes: [constant('m1', '1'), constant('m2', '5')],
          edges: [edge('m1', 'm2')],
        }),
        comment('n4', 'new'),
        comment('n5', 'new too'),
      ],
      edges: [],
    });
    expect(summarizeSchemaChange(before, after)).toEqual({
      nodesAdded: 3,
      nodesRemoved: 1,
      nodesChanged: 1,
      edgesAdded: 1,
      edgesRemoved: 1,
    });
  });

  it('counts a whole schema as added or removed', () => {
    const schema = CellSchema.parse({
      schemaVersion: 1,
      nodes: [constant('n1', '1'), constant('n2', '2')],
      edges: [edge('n1', 'n2')],
    });
    expect(summarizeSchemaChange(null, schema)).toMatchObject({ nodesAdded: 2, edgesAdded: 1 });
    expect(summarizeSchemaChange(schema, null)).toMatchObject({ nodesRemoved: 2, edgesRemoved: 1 });
    expect(summarizeSchemaChange(schema, schema)).toEqual({
      nodesAdded: 0,
      nodesRemoved: 0,
      nodesChanged: 0,
      edgesAdded: 0,
      edgesRemoved: 0,
    });
  });
});
