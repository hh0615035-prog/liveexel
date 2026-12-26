import { Operation, Workbook, type CellValue } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { applyOperation } from './apply.js';
import { overlayDraft } from './overlay.js';

const AT = '2026-12-26T10:00:00Z';
const num = (value: string): CellValue => ({ type: 'number', value });

const MAIN = Workbook.parse({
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
      columns: [{ id: 'k1', name: 'Price', type: 'number', width: 100 }],
      rows: [{ id: 'r1' }],
      cells: [{ id: 'c1', rowId: 'r1', columnId: 'k1', value: num('1') }],
    },
  ],
});

const setValue = (id: string, from: CellValue, to: CellValue, cellId = 'c1', rowId = 'r1') =>
  Operation.parse({
    id,
    at: AT,
    kind: 'setCellValue',
    cell: { tableId: 't1', cellId, rowId, columnId: 'k1' },
    presence: cellId === 'c1' ? 'existing' : 'create',
    from,
    to,
  });

const addRow = Operation.parse({
  id: 'op-row',
  at: AT,
  kind: 'addRow',
  tableId: 't1',
  row: { id: 'r2' },
  index: 1,
  cells: [],
});

const valueOf = (workbook: Workbook, cellId: string) =>
  workbook.tables[0]?.cells.find((cell) => cell.id === cellId)?.value;

/** Freezes a value and everything inside it, so any mutation throws. */
const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
};

describe('overlayDraft', () => {
  it('is main itself for a draft without changes', () => {
    const view = overlayDraft(MAIN, []);
    expect(view.workbook).toEqual(MAIN);
    expect(view.applied).toEqual([]);
    expect(view.skipped).toEqual([]);
  });

  it('applies the changes in order, keeping main revision and main untouched', () => {
    const main = deepFreeze(structuredClone(MAIN));
    const changes = [
      { operation: setValue('op1', num('1'), num('2')) },
      { operation: addRow },
      { operation: setValue('op2', { type: 'empty' }, num('9'), 'c2', 'r2') },
    ];
    const view = overlayDraft(main, changes);
    expect(valueOf(view.workbook, 'c1')).toEqual(num('2'));
    expect(valueOf(view.workbook, 'c2')).toEqual(num('9'));
    expect(view.workbook.tables[0]?.rows.map((row) => row.id)).toEqual(['r1', 'r2']);
    expect(view.workbook.revision).toBe(MAIN.revision);
    expect(view.applied.map((op) => op.id)).toEqual(['op1', 'op-row', 'op2']);
    expect(valueOf(main, 'c1')).toEqual(num('1'));
  });

  it('gives the same view as applying the operations one by one', () => {
    const operations = [setValue('op1', num('1'), num('2')), setValue('op2', num('2'), num('3'))];
    let expected = MAIN;
    for (const operation of operations) {
      const result = applyOperation(expected, operation);
      if (!result.ok) throw new Error('fixture does not apply');
      expected = result.workbook;
    }
    expect(
      overlayDraft(
        MAIN,
        operations.map((operation) => ({ operation })),
      ).workbook,
    ).toEqual(expected);
  });

  it('leaves out changes that no longer apply to main, and keeps the rest', () => {
    // An admin set c1 to 5 on main after the member changed it from 1 to 2.
    const moved = applyOperation(MAIN, setValue('admin', num('1'), num('5')));
    if (!moved.ok) throw new Error('fixture does not apply');
    const main = { ...moved.workbook, revision: 5 };
    const view = overlayDraft(main, [
      { operation: setValue('op1', num('1'), num('2')) },
      { operation: addRow },
    ]);
    expect(valueOf(view.workbook, 'c1')).toEqual(num('5'));
    expect(view.workbook.tables[0]?.rows).toHaveLength(2);
    expect(view.workbook.revision).toBe(5);
    expect(view.applied.map((op) => op.id)).toEqual(['op-row']);
    expect(view.skipped.map((s) => s.operation.id)).toEqual(['op1']);
    expect(view.skipped[0]?.error.code).toBe('Conflict');
  });

  it('skips a change whose target main removed, and the changes built on a skipped one', () => {
    const view = overlayDraft(MAIN, [
      { operation: setValue('op2', { type: 'empty' }, num('9'), 'c2', 'r2') },
    ]);
    expect(view.applied).toEqual([]);
    expect(view.skipped[0]?.error).toMatchObject({ code: 'NotFound', entity: 'row' });
    expect(view.workbook).toEqual(MAIN);
  });
});

describe('overlayDraft with settle', () => {
  // c2 shows c1 times ten, computed by the host; the author removed c2's row after seeing 20.
  const WITH_ROW = (() => {
    const added = applyOperation(MAIN, addRow);
    if (!added.ok) throw new Error('fixture does not apply');
    const cell = applyOperation(
      added.workbook,
      setValue('op-c2', { type: 'empty' }, num('10'), 'c2', 'r2'),
    );
    if (!cell.ok) throw new Error('fixture does not apply');
    return cell.workbook;
  })();
  const removeRowCarrying = (id: string, value: CellValue) =>
    Operation.parse({
      id,
      at: AT,
      kind: 'removeRow',
      tableId: 't1',
      row: { id: 'r2' },
      index: 1,
      cells: [{ id: 'c2', rowId: 'r2', columnId: 'k1', value }],
    });
  const removeRow = removeRowCarrying('op-remove', num('20'));
  const settle = (workbook: Workbook, changed: readonly string[]) => {
    calls.push([...changed]);
    const c1 = valueOf(workbook, 'c1');
    const c2 = valueOf(workbook, 'c2');
    if (c1?.type !== 'number' || c2 === undefined) return workbook;
    const next = applyOperation(
      workbook,
      Operation.parse({
        id: 'computed',
        at: AT,
        kind: 'setCellValue',
        cell: { tableId: 't1', cellId: 'c2', rowId: 'r2', columnId: 'k1' },
        presence: 'existing',
        from: c2,
        to: num(String(Number(c1.value) * 10)),
      }),
    );
    return next.ok ? next.workbook : workbook;
  };
  let calls: string[][] = [];

  it('settles computed values before retrying a change that carries them', () => {
    calls = [];
    const changes = [{ operation: setValue('op1', num('1'), num('2')) }, { operation: removeRow }];
    const view = overlayDraft(WITH_ROW, changes, {
      settle: (workbook, changed) => settle(workbook, changed),
    });
    expect(view.applied.map((op) => op.id)).toEqual(['op1', 'op-remove']);
    expect(view.skipped).toEqual([]);
    expect(calls).toEqual([['c1']]);
    expect(view.workbook.tables[0]?.rows.map((row) => row.id)).toEqual(['r1']);
    expect(view.unsettled).toEqual(['c2']);
  });

  it('skips the change when settling does not help, and never settles without changes', () => {
    calls = [];
    const stale = removeRowCarrying('op-remove', num('999'));
    const view = overlayDraft(WITH_ROW, [{ operation: stale }], { settle });
    expect(view.skipped.map((s) => s.operation.id)).toEqual(['op-remove']);
    expect(calls).toEqual([]);
  });

  it('without settle, reports every changed cell as unsettled', () => {
    const view = overlayDraft(MAIN, [{ operation: setValue('op1', num('1'), num('2')) }]);
    expect(view.unsettled).toEqual(['c1']);
  });
});
