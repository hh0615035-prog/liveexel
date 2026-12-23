import { describe, expect, it } from 'vitest';
import { CELL_SCHEMA_VERSION } from './cell-schema.js';
import { maxRowsPerTable } from './limits.js';
import { Table, WORKBOOK_SCHEMA_VERSION, Workbook } from './workbook.js';

const table = {
  id: 't1',
  name: 'Prices',
  position: { x: -120, y: 40.5 },
  size: { width: 640, height: 320 },
  columns: [
    { id: 'col1', name: 'Item', type: 'text', width: 160 },
    { id: 'col2', name: 'Price', type: 'currency', width: 120, format: '0.00' },
  ],
  rows: [{ id: 'r1' }, { id: 'r2', height: 32 }],
  cells: [
    { id: 'c1', rowId: 'r1', columnId: 'col1', value: { type: 'text', value: 'Coffee' } },
    {
      id: 'c2',
      rowId: 'r1',
      columnId: 'col2',
      value: { type: 'currency', amount: '3.50', currency: 'EUR' },
      schema: {
        schemaVersion: CELL_SCHEMA_VERSION,
        nodes: [
          {
            id: 'n1',
            kind: 'constant',
            kindVersion: 1,
            inputs: [],
            outputs: [{ key: 'value', type: 'currency' }],
            config: { value: { type: 'currency', amount: '3.50', currency: 'EUR' } },
          },
        ],
        edges: [],
      },
      settings: {
        schedule: { type: 'daily', time: '08:00', timeZone: 'Europe/Berlin' },
        paused: false,
        triggerOnDependencyChange: true,
        webhookTrigger: false,
        changeThresholdPercent: 1,
        historyEnabled: true,
      },
      style: { textColor: '#1A1A1A', align: 'right' },
    },
  ],
};

const workbook = {
  id: 'wb1',
  workspaceId: 'ws1',
  name: 'Budget',
  schemaVersion: WORKBOOK_SCHEMA_VERSION,
  revision: 0,
  tables: [table],
};

describe('Workbook', () => {
  it('accepts a complete workbook', () => {
    expect(Workbook.parse(workbook)).toEqual(workbook);
  });

  it('still opens a workbook saved before merged cells existed (no merges field)', () => {
    expect('merges' in table).toBe(false);
    expect(Workbook.safeParse(workbook).success).toBe(true);
  });

  it('accepts merged ranges', () => {
    const merges = [
      { topRowId: 'r1', leftColumnId: 'col1', bottomRowId: 'r2', rightColumnId: 'col1' },
    ];
    expect(
      Workbook.parse({ ...workbook, tables: [{ ...table, merges }] }).tables[0]?.merges,
    ).toEqual(merges);
  });

  it('still opens a workbook saved before row names and border, radius and font existed', () => {
    expect(table.rows.some((row) => 'name' in row)).toBe(false);
    expect(Workbook.safeParse(workbook).success).toBe(true);
  });

  it('accepts row names and the border, radius and font styles', () => {
    const styled = {
      ...table,
      rows: [{ id: 'r1', name: 'Opening' }, { id: 'r2' }],
      cells: [
        {
          id: 'c1',
          rowId: 'r1',
          columnId: 'col1',
          value: { type: 'empty' },
          style: { backgroundColor: '#FFEEAA', border: 'thick', radius: 'small', font: 'mono' },
        },
      ],
    };
    expect(Table.parse(styled)).toEqual(styled);
  });

  it('accepts an empty workbook at a later revision', () => {
    expect(Workbook.safeParse({ ...workbook, tables: [], revision: 17 }).success).toBe(true);
  });

  it.each([
    ['negative revision', { ...workbook, revision: -1 }],
    ['fractional revision', { ...workbook, revision: 1.5 }],
    ['missing revision', { ...workbook, revision: undefined }],
    ['other schemaVersion', { ...workbook, schemaVersion: WORKBOOK_SCHEMA_VERSION + 1 }],
    ['missing schemaVersion', { ...workbook, schemaVersion: undefined }],
    ['empty name', { ...workbook, name: '' }],
    ['unknown field', { ...workbook, owner: 'someone' }],
    [
      'invalid table inside',
      { ...workbook, tables: [{ ...table, size: { width: 0, height: 10 } }] },
    ],
  ])('rejects %s', (_case, value) => {
    expect(Workbook.safeParse(value).success).toBe(false);
  });
});

describe('Table', () => {
  it.each([
    ['zero width', { ...table, size: { width: 0, height: 100 } }],
    ['non-numeric position', { ...table, position: { x: '0', y: 0 } }],
    ['column without width', { ...table, columns: [{ id: 'c', name: 'A', type: 'text' }] }],
    [
      'column of type empty',
      { ...table, columns: [{ id: 'c', name: 'A', type: 'empty', width: 10 }] },
    ],
    ['row with zero height', { ...table, rows: [{ id: 'r', height: 0 }] }],
    ['row with an empty name', { ...table, rows: [{ id: 'r', name: '' }] }],
    [
      'unknown border style',
      {
        ...table,
        cells: [
          {
            id: 'c',
            rowId: 'r1',
            columnId: 'col1',
            value: { type: 'empty' },
            style: { border: 'dotted' },
          },
        ],
      },
    ],
    [
      'unknown font',
      {
        ...table,
        cells: [
          {
            id: 'c',
            rowId: 'r1',
            columnId: 'col1',
            value: { type: 'empty' },
            style: { font: 'Comic Sans' },
          },
        ],
      },
    ],
    [
      'cell with an invalid value',
      {
        ...table,
        cells: [{ id: 'c', rowId: 'r1', columnId: 'col1', value: { type: 'number', value: 'x' } }],
      },
    ],
    [
      'cell style mixed into the value',
      {
        ...table,
        cells: [{ id: 'c', rowId: 'r1', columnId: 'col1', value: { type: 'empty', bold: true } }],
      },
    ],
  ])('rejects %s', (_case, value) => {
    expect(Table.safeParse(value).success).toBe(false);
  });

  it('rejects a merged range without all four corners', () => {
    const merges = [{ topRowId: 'r1', leftColumnId: 'col1', bottomRowId: 'r2' }];
    expect(Table.safeParse({ ...table, merges }).success).toBe(false);
  });

  it(`rejects more than ${String(maxRowsPerTable)} rows`, () => {
    const rows = Array.from({ length: maxRowsPerTable + 1 }, (_, i) => ({ id: `r${String(i)}` }));
    expect(Table.safeParse({ ...table, rows, cells: [] }).success).toBe(false);
  });
});
