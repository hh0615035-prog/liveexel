import { maxUndoOperations, type Operation, type Workbook } from '@livetables/contracts';
import { applyOperation } from '@livetables/engine';
import { describe, expect, it } from 'vitest';
import {
  dispatchStep,
  externalStep,
  redoStep,
  startHistory,
  undoStep,
  type StepResult,
  type WorkbookHistory,
} from './history.js';
import { sampleWorkbook } from './sample-workbook.js';
import { counterIdentity, operation, renamePrices, setQuantity } from './test-kit.js';

const ok = (result: StepResult): WorkbookHistory => {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
  return result.history;
};
const quantityOf = (workbook: Workbook): unknown =>
  workbook.tables[1]?.cells.find((cell) => cell.id === 'order-quantity-1')?.value;
const run = (history: WorkbookHistory, operations: readonly Operation[]): WorkbookHistory => {
  const identity = counterIdentity();
  return operations.reduce((current, next) => ok(dispatchStep(current, [next], identity)), history);
};

/** A change of each family: a cell value, a table, a new row and cell in it, a merge. */
const MIXED: readonly Operation[] = [
  setQuantity('2', '4'),
  renamePrices('Prices', 'Menu'),
  operation({ kind: 'addRow', tableId: 'prices', row: { id: 'prices-r4' }, index: 3, cells: [] }),
  operation({
    kind: 'setCellValue',
    cell: {
      tableId: 'prices',
      cellId: 'prices-item-4',
      rowId: 'prices-r4',
      columnId: 'prices-item',
    },
    presence: 'create',
    from: { type: 'empty' },
    to: { type: 'text', value: 'Juice' },
  }),
  operation({
    kind: 'mergeCells',
    tableId: 'order',
    range: {
      topRowId: 'order-r4',
      leftColumnId: 'order-item',
      bottomRowId: 'order-r4',
      rightColumnId: 'order-quantity',
    },
  }),
];

describe('dispatchStep', () => {
  it('applies the operation with the engine and makes it undoable', () => {
    const start = startHistory(sampleWorkbook);
    const change = setQuantity('2', '5');
    const result = dispatchStep(start, [change], counterIdentity());
    const expected = applyOperation(sampleWorkbook, change);
    if (!expected.ok) throw new Error('fixture');
    expect(ok(result).workbook).toEqual(expected.workbook);
    expect(ok(result).undo).toHaveLength(1);
    expect(ok(result).redo).toEqual([]);
    expect(result.ok && result.applied).toEqual([change]);
  });

  it('records the inverse from invertOperation, with its own identity', () => {
    const history = ok(
      dispatchStep(startHistory(sampleWorkbook), [setQuantity('2', '5')], counterIdentity()),
    );
    expect(history.undo[0]?.inverses).toEqual([{ ...setQuantity('5', '2'), id: 'op-1' }]);
  });

  it('changes nothing when the operation does not apply', () => {
    const start = startHistory(sampleWorkbook);
    const stale = dispatchStep(start, [setQuantity('9', '10')], counterIdentity());
    expect(stale).toEqual({
      ok: false,
      error: { code: 'Conflict', field: 'from' },
      history: start,
    });
    expect(stale.history).toBe(start);
  });

  it('rejects data that is not an operation', () => {
    const start = startHistory(sampleWorkbook);
    const bogus = { kind: 'setCellValue' } as unknown as Operation;
    const result = dispatchStep(start, [bogus], counterIdentity());
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.code).toBe('InvalidOperation');
    expect(result.history).toBe(start);
  });

  it('clears what could be redone', () => {
    const identity = counterIdentity();
    const undone = ok(
      undoStep(run(startHistory(sampleWorkbook), [setQuantity('2', '3')]), identity),
    );
    expect(undone.redo).toHaveLength(1);
    expect(ok(dispatchStep(undone, [setQuantity('2', '4')], identity)).redo).toEqual([]);
  });

  it('keeps its own copy of the operation', () => {
    const change = setQuantity('2', '4');
    const identity = counterIdentity();
    const history = ok(dispatchStep(startHistory(sampleWorkbook), [change], identity));
    if (change.kind === 'setCellValue') change.to = { type: 'number', value: '99' };
    const again = ok(redoStep(ok(undoStep(history, identity)), identity));
    expect(quantityOf(again.workbook)).toEqual({ type: 'number', value: '4' });
  });
});

describe('a change of several operations', () => {
  const batch = [setQuantity('2', '3'), setQuantity('3', '4'), renamePrices('Prices', 'Menu')];

  it('applies them in order as one undo entry, with the inverses in undo order', () => {
    const result = dispatchStep(startHistory(sampleWorkbook), batch, counterIdentity());
    const history = ok(result);
    expect(quantityOf(history.workbook)).toEqual({ type: 'number', value: '4' });
    expect(history.workbook.tables[0]?.name).toBe('Menu');
    expect(history.undo).toHaveLength(1);
    expect(history.undo[0]?.operations).toEqual(batch);
    expect(history.undo[0]?.inverses).toEqual([
      { ...renamePrices('Menu', 'Prices'), id: 'op-3' },
      { ...setQuantity('4', '3'), id: 'op-2' },
      { ...setQuantity('3', '2'), id: 'op-1' },
    ]);
    expect(result.ok && result.applied).toEqual(batch);
  });

  it('undoes and redoes all of them in one step', () => {
    const identity = counterIdentity();
    const done = ok(dispatchStep(startHistory(sampleWorkbook), batch, identity));
    const undone = ok(undoStep(done, identity));
    expect(undone.workbook).toEqual(sampleWorkbook);
    expect(undone.undo).toEqual([]);
    const redone = ok(redoStep(undone, identity));
    expect(redone.workbook).toEqual(done.workbook);
  });

  it('applies none of them when one does not apply', () => {
    const start = startHistory(sampleWorkbook);
    const result = dispatchStep(
      start,
      [setQuantity('2', '3'), setQuantity('9', '4')],
      counterIdentity(),
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'Conflict', field: 'from' },
      history: start,
    });
  });

  it('refuses an empty change', () => {
    const start = startHistory(sampleWorkbook);
    expect(dispatchStep(start, [], counterIdentity())).toEqual({
      ok: false,
      error: { code: 'NothingToApply' },
      history: start,
    });
  });

  it('an undo that stops applying halfway changes nothing', () => {
    const stale: WorkbookHistory = {
      workbook: sampleWorkbook,
      undo: [
        {
          operations: [setQuantity('1', '2'), setQuantity('2', '5')],
          inverses: [setQuantity('2', '1'), setQuantity('5', '2')],
        },
      ],
      redo: [],
    };
    const result = undoStep(stale, counterIdentity());
    expect(!result.ok && result.error.code).toBe('Conflict');
    expect(result.history.workbook).toBe(sampleWorkbook);
  });
});

describe('undoStep and redoStep', () => {
  it('undo applies the inverse as a new operation and restores the workbook', () => {
    const changed = run(startHistory(sampleWorkbook), [setQuantity('2', '5')]);
    const identity = counterIdentity();
    identity();
    const result = undoStep(changed, identity);
    expect(ok(result).workbook).toEqual(sampleWorkbook);
    expect(ok(result).undo).toEqual([]);
    expect(ok(result).redo).toEqual(changed.undo);
    expect(result.ok && result.applied).toEqual([{ ...setQuantity('5', '2'), id: 'op-2' }]);
  });

  it('redo applies the change again as a new operation', () => {
    const changed = run(startHistory(sampleWorkbook), [setQuantity('2', '5')]);
    const identity = counterIdentity();
    const undone = ok(undoStep(changed, identity));
    const result = redoStep(undone, identity);
    expect(ok(result).workbook).toEqual(changed.workbook);
    expect(ok(result).undo).toEqual(changed.undo);
    expect(ok(result).redo).toEqual([]);
    expect(result.ok && result.applied).toEqual([{ ...setQuantity('2', '5'), id: 'op-2' }]);
  });

  it('undoes and redoes every kind of change in order', () => {
    const done = run(startHistory(sampleWorkbook), MIXED);
    const identity = counterIdentity();
    let current = done;
    for (let step = 0; step < MIXED.length; step += 1) current = ok(undoStep(current, identity));
    expect(current.workbook).toEqual(sampleWorkbook);
    for (let step = 0; step < MIXED.length; step += 1) current = ok(redoStep(current, identity));
    expect(current.workbook).toEqual(done.workbook);
    expect(current.undo).toEqual(done.undo);
  });

  it('reports when there is nothing to undo or redo', () => {
    const start = startHistory(sampleWorkbook);
    expect(undoStep(start, counterIdentity())).toEqual({
      ok: false,
      error: { code: 'NothingToUndo' },
      history: start,
    });
    expect(redoStep(start, counterIdentity())).toEqual({
      ok: false,
      error: { code: 'NothingToRedo' },
      history: start,
    });
  });

  it('drops the undo history when its newest entry no longer applies', () => {
    const stale: WorkbookHistory = {
      workbook: sampleWorkbook,
      undo: [
        { operations: [setQuantity('1', '2')], inverses: [setQuantity('2', '1')] },
        { operations: [setQuantity('9', '10')], inverses: [setQuantity('10', '9')] },
      ],
      redo: [{ operations: [setQuantity('2', '3')], inverses: [setQuantity('3', '2')] }],
    };
    const result = undoStep(stale, counterIdentity());
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.code).toBe('Conflict');
    expect(result.history).toEqual({ ...stale, undo: [] });
    expect(result.history.workbook).toBe(sampleWorkbook);
  });

  it('drops the redo history when its newest entry no longer applies', () => {
    const stale: WorkbookHistory = {
      workbook: sampleWorkbook,
      undo: [{ operations: [setQuantity('1', '2')], inverses: [setQuantity('2', '1')] }],
      redo: [{ operations: [setQuantity('9', '10')], inverses: [setQuantity('10', '9')] }],
    };
    const result = redoStep(stale, counterIdentity());
    expect(!result.ok && result.error.code).toBe('Conflict');
    expect(result.history).toEqual({ ...stale, redo: [] });
  });
});

describe('the undo limit', () => {
  const steps = maxUndoOperations + 5;
  const changes = Array.from({ length: steps }, (_, index) =>
    setQuantity(String(index + 2), String(index + 3)),
  );

  it(`keeps the newest ${String(maxUndoOperations)} changes`, () => {
    const history = run(startHistory(sampleWorkbook), changes);
    expect(history.undo).toHaveLength(maxUndoOperations);
    expect(history.undo[0]?.operations).toEqual([changes[5]]);
    expect(history.undo.at(-1)?.operations).toEqual([changes.at(-1)]);
  });

  it('undoes back to the oldest kept change, then stops', () => {
    const identity = counterIdentity();
    let current = run(startHistory(sampleWorkbook), changes);
    for (let step = 0; step < maxUndoOperations; step += 1)
      current = ok(undoStep(current, identity));
    expect(quantityOf(current.workbook)).toEqual({ type: 'number', value: '7' });
    expect(undoStep(current, identity).ok).toBe(false);
    expect(current.redo).toHaveLength(maxUndoOperations);
  });

  it('also holds after redoing', () => {
    const identity = counterIdentity();
    const full = run(startHistory(sampleWorkbook), changes);
    const again = ok(redoStep(ok(undoStep(full, identity)), identity));
    expect(again.undo).toHaveLength(maxUndoOperations);
  });
});

describe('externalStep', () => {
  it('applies every operation or none, and keeps the undo and redo history', () => {
    const identity = counterIdentity();
    const edited = ok(
      dispatchStep(startHistory(sampleWorkbook), [setQuantity('2', '4')], identity),
    );
    const undone = ok(undoStep(edited, identity));
    const applied = externalStep(undone, [renamePrices('Prices', 'Price list')]);
    if (!applied.ok) throw new Error('expected the change to apply');
    expect(applied.history.workbook.tables[0]?.name).toBe('Price list');
    expect(applied.history.undo).toBe(undone.undo);
    expect(applied.history.redo).toBe(undone.redo);
    expect(applied.applied).toEqual([renamePrices('Prices', 'Price list')]);

    const refused = externalStep(undone, [
      renamePrices('Prices', 'Price list'),
      renamePrices('Nope', 'X'),
    ]);
    expect(refused.ok).toBe(false);
    expect(refused.history).toBe(undone);
    expect(externalStep(undone, [])).toMatchObject({
      ok: false,
      error: { code: 'NothingToApply' },
    });
  });
});
