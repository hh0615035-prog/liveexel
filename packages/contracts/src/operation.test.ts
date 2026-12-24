import { describe, expect, it } from 'vitest';
import { Operation, type OperationKind } from './operation.js';

const base = { id: 'op1', at: '2026-12-22T10:00:00Z' };
const cell = { tableId: 't1', cellId: 'c1', rowId: 'r1', columnId: 'col1' };
const table = {
  id: 't1',
  name: 'Prices',
  position: { x: 0, y: 0 },
  size: { width: 100, height: 100 },
  columns: [],
  rows: [],
  cells: [],
};
const column = { id: 'col1', name: 'Price', type: 'number', width: 80 };
const range = { topRowId: 'r1', leftColumnId: 'col1', bottomRowId: 'r2', rightColumnId: 'col2' };
const num = (value: string) => ({ type: 'number', value });

/** One valid operation per kind. */
const valid: Record<OperationKind, Record<string, unknown>> = {
  setCellValue: { cell, presence: 'existing', from: num('1'), to: num('2') },
  setCellSchema: {
    cell,
    presence: 'create',
    from: null,
    to: { schemaVersion: 1, nodes: [], edges: [] },
  },
  setCellSettings: {
    cell,
    presence: 'existing',
    from: null,
    to: {
      paused: true,
      triggerOnDependencyChange: true,
      webhookTrigger: false,
      historyEnabled: false,
    },
  },
  setCellStyle: { cell, presence: 'remove', from: { bold: true }, to: null },
  addTable: { table, index: 0 },
  removeTable: { table, index: 2 },
  renameTable: { tableId: 't1', from: 'Prices', to: 'Costs' },
  moveTable: { tableId: 't1', from: { x: 0, y: 0 }, to: { x: -10, y: 5.5 } },
  resizeTable: { tableId: 't1', from: { width: 1, height: 1 }, to: { width: 2, height: 3 } },
  addColumn: { tableId: 't1', column, index: 0, cells: [] },
  removeColumn: {
    tableId: 't1',
    column,
    index: 1,
    cells: [{ id: 'c1', rowId: 'r1', columnId: 'col1', value: num('1') }],
  },
  renameColumn: { tableId: 't1', columnId: 'col1', from: 'Price', to: 'Cost' },
  changeColumnType: { tableId: 't1', columnId: 'col1', from: 'number', to: 'currency' },
  addRow: { tableId: 't1', row: { id: 'r1' }, index: 0, cells: [] },
  removeRow: { tableId: 't1', row: { id: 'r1', height: 30, name: 'Total' }, index: 0, cells: [] },
  renameRow: { tableId: 't1', rowId: 'r1', from: null, to: 'Total' },
  setRowHeight: { tableId: 't1', rowId: 'r1', from: 30, to: null },
  setColumnWidth: { tableId: 't1', columnId: 'col1', from: 80, to: 120 },
  setColumnFormat: { tableId: 't1', columnId: 'col1', from: null, to: '0.00' },
  mergeCells: { tableId: 't1', range },
  unmergeCells: { tableId: 't1', range },
  setCustomBlock: {
    blockId: 'blk1',
    from: null,
    to: {
      id: 'blk1',
      name: 'Double',
      versions: [
        {
          version: 1,
          inputs: [],
          outputs: [{ key: 'value', type: 'number', source: { nodeId: 'n1', port: 'value' } }],
          body: { schemaVersion: 1, nodes: [], edges: [] },
        },
      ],
    },
  },
};

const op = (kind: string, fields: Record<string, unknown>) => ({ ...base, kind, ...fields });

describe('Operation', () => {
  it.each(Object.entries(valid))('accepts %s', (kind, fields) => {
    expect(Operation.parse(op(kind, fields))).toEqual(op(kind, fields));
  });

  it('covers every operation kind of the union', () => {
    expect(Object.keys(valid).sort()).toEqual(
      Operation.options.map((option) => option.shape.kind.value).sort(),
    );
  });

  it.each([
    ['missing id', { ...op('renameTable', valid.renameTable), id: undefined }],
    ['missing timestamp', { ...op('renameTable', valid.renameTable), at: undefined }],
    [
      'timestamp with an offset',
      { ...op('renameTable', valid.renameTable), at: '2026-12-22T10:00:00+02:00' },
    ],
    ['invalid id', { ...op('renameTable', valid.renameTable), id: 'op 1' }],
    ['unknown kind', op('deleteWorkbook', {})],
    ['unknown presence', op('setCellValue', { ...valid.setCellValue, presence: 'maybe' })],
    ['missing from', op('setCellValue', { cell, presence: 'existing', to: num('1') })],
    ['null value (only Empty)', op('setCellValue', { ...valid.setCellValue, to: null })],
    ['extra field', op('renameTable', { ...valid.renameTable, by: 'someone' })],
    ['negative index', op('addRow', { ...valid.addRow, index: -1 })],
    ['fractional index', op('addTable', { ...valid.addTable, index: 0.5 })],
    ['empty table name', op('renameTable', { ...valid.renameTable, to: '' })],
    ['column type empty', op('changeColumnType', { ...valid.changeColumnType, to: 'empty' })],
    ['zero column width', op('setColumnWidth', { ...valid.setColumnWidth, to: 0 })],
    [
      'cell address without a table',
      op('setCellStyle', { ...valid.setCellStyle, cell: { ...cell, tableId: undefined } }),
    ],
    [
      'range without a corner',
      op('mergeCells', { tableId: 't1', range: { ...range, bottomRowId: undefined } }),
    ],
  ])('rejects %s', (_name, value) => {
    expect(Operation.safeParse(value).success).toBe(false);
  });
});
