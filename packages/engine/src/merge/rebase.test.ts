import { Operation, Workbook, type CellValue } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { applyOperation } from '../operations/apply.js';
import { rebaseOperation, type Rebased } from './rebase.js';

const AT = '2026-12-26T10:00:00Z';
const num = (value: string): CellValue => ({ type: 'number', value });

const MAIN = Workbook.parse({
  id: 'wb1',
  workspaceId: 'ws1',
  name: 'Shop',
  schemaVersion: 1,
  revision: 2,
  tables: [
    {
      id: 't1',
      name: 'Prices',
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      columns: [
        { id: 'k1', name: 'Price', type: 'number', width: 100 },
        { id: 'k2', name: 'Stock', type: 'number', width: 120, format: '0.00' },
      ],
      rows: [{ id: 'r1', height: 30 }, { id: 'r2' }, { id: 'r3' }],
      cells: [
        { id: 'c1', rowId: 'r1', columnId: 'k1', value: num('7') },
        { id: 'c2', rowId: 'r1', columnId: 'k2', value: num('2'), style: { bold: true } },
      ],
      merges: [{ topRowId: 'r2', leftColumnId: 'k1', bottomRowId: 'r2', rightColumnId: 'k2' }],
    },
  ],
});

const op = (data: Record<string, unknown>) => Operation.parse({ id: 'op1', at: AT, ...data });
const cellOp = (
  kind: string,
  cellId: string,
  rowId: string,
  columnId: string,
  from: unknown,
  to: unknown,
) =>
  op({
    kind,
    cell: { tableId: 't1', cellId, rowId, columnId },
    presence: 'existing',
    from,
    to,
  });

/** The rebased operation, which must apply to MAIN. */
const applied = (rebased: Rebased): Operation => {
  if (rebased.kind !== 'operation') throw new Error(`not an operation: ${rebased.kind}`);
  expect(applyOperation(MAIN, rebased.operation).ok).toBe(true);
  return rebased.operation;
};

describe('rebaseOperation', () => {
  it('reads a cell operation’s from state and cell ID from main', () => {
    const rebased = applied(
      rebaseOperation(MAIN, cellOp('setCellValue', 'old', 'r1', 'k1', num('1'), num('10'))),
    );
    expect(rebased).toMatchObject({
      cell: { cellId: 'c1' },
      presence: 'existing',
      from: num('7'),
      to: num('10'),
    });
  });

  it('creates a cell main does not have, and removes one that would be blank', () => {
    expect(
      applied(rebaseOperation(MAIN, cellOp('setCellValue', 'c9', 'r3', 'k2', num('0'), num('5')))),
    ).toMatchObject({ presence: 'create', from: { type: 'empty' } });
    expect(
      applied(
        rebaseOperation(
          MAIN,
          cellOp('setCellValue', 'c1', 'r1', 'k1', num('1'), { type: 'empty' }),
        ),
      ),
    ).toMatchObject({ presence: 'remove', from: num('7') });
    expect(
      applied(
        rebaseOperation(MAIN, cellOp('setCellStyle', 'c2', 'r1', 'k2', null, { italic: true })),
      ),
    ).toMatchObject({ presence: 'existing', from: { bold: true } });
  });

  it.each<[string, Operation, Rebased['kind']]>([
    [
      'a value main already has',
      cellOp('setCellValue', 'c1', 'r1', 'k1', num('1'), num('7')),
      'noop',
    ],
    [
      'clearing a cell main does not have',
      cellOp('setCellValue', 'c9', 'r2', 'k1', num('1'), { type: 'empty' }),
      'noop',
    ],
    [
      'a cell in a row main removed',
      cellOp('setCellValue', 'c9', 'r9', 'k1', num('1'), num('2')),
      'impossible',
    ],
    [
      'a new cell whose ID main uses elsewhere',
      cellOp('setCellValue', 'c1', 'r3', 'k2', num('1'), num('2')),
      'impossible',
    ],
    [
      'renaming a table main removed',
      op({ kind: 'renameTable', tableId: 't9', from: 'A', to: 'B' }),
      'impossible',
    ],
    [
      'renaming to the name main has',
      op({ kind: 'renameTable', tableId: 't1', from: 'A', to: 'Prices' }),
      'noop',
    ],
    [
      'removing a row main removed',
      op({ kind: 'removeRow', tableId: 't1', row: { id: 'r9' }, index: 0, cells: [] }),
      'noop',
    ],
    [
      'adding a row main already has',
      op({ kind: 'addRow', tableId: 't1', row: { id: 'r1' }, index: 0, cells: [] }),
      'impossible',
    ],
    [
      'unmerging what main does not merge',
      op({
        kind: 'unmergeCells',
        tableId: 't1',
        range: { topRowId: 'r1', leftColumnId: 'k1', bottomRowId: 'r1', rightColumnId: 'k2' },
      }),
      'noop',
    ],
  ])('makes %s %s', (_label, operation, kind) => {
    expect(rebaseOperation(MAIN, operation).kind).toBe(kind);
  });

  it('refreshes what a removed row carries', () => {
    const stale = op({ kind: 'removeRow', tableId: 't1', row: { id: 'r1' }, index: 1, cells: [] });
    expect(applyOperation(MAIN, stale).ok).toBe(false);
    expect(applied(rebaseOperation(MAIN, stale))).toMatchObject({
      row: { id: 'r1', height: 30 },
      index: 0,
      cells: [{ id: 'c1' }, { id: 'c2' }],
    });
  });

  it('reads column and row fields from main', () => {
    expect(
      applied(
        rebaseOperation(
          MAIN,
          op({ kind: 'setColumnFormat', tableId: 't1', columnId: 'k2', from: null, to: '0' }),
        ),
      ),
    ).toMatchObject({ from: '0.00', to: '0' });
    expect(
      applied(
        rebaseOperation(
          MAIN,
          op({ kind: 'setRowHeight', tableId: 't1', rowId: 'r1', from: null, to: 40 }),
        ),
      ),
    ).toMatchObject({ from: 30, to: 40 });
  });

  it('keeps added rows at most at the end, with only cells of existing columns', () => {
    const added = op({
      kind: 'addRow',
      tableId: 't1',
      row: { id: 'r5' },
      index: 9,
      cells: [
        { id: 'c5', rowId: 'r5', columnId: 'k1', value: num('1') },
        { id: 'c6', rowId: 'r5', columnId: 'k9', value: num('1') },
      ],
    });
    expect(applied(rebaseOperation(MAIN, added))).toMatchObject({
      index: 3,
      cells: [{ id: 'c5' }],
    });
  });
});
