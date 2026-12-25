import { CellId, TableId, Workbook } from '@livetables/contracts';
import { describe, expect, it, vi } from 'vitest';
import { deepFreeze } from './freeze.js';
import { browserIdentity, identitySource } from './identity.js';
import { sampleWorkbook } from './sample-workbook.js';
import {
  selectCanRedo,
  selectCanUndo,
  selectCell,
  selectTable,
  selectTables,
  selectWorkbook,
  selectWorkbookName,
} from './selectors.js';
import { createWorkbookStore } from './store.js';
import { NOW, counterIdentity, renamePrices, setQuantity } from './test-kit.js';

const newStore = () => createWorkbookStore(sampleWorkbook, counterIdentity());

describe('createWorkbookStore', () => {
  it('exposes no way to change the state other than dispatch, undo, redo and applyExternal', () => {
    expect(Object.keys(newStore()).sort()).toEqual([
      'applyExternal',
      'dispatch',
      'dispatchAll',
      'getInitialState',
      'getState',
      'onLocalChange',
      'redo',
      'subscribe',
      'undo',
    ]);
  });

  it('holds a validated copy of the workbook with an empty history', () => {
    const own = structuredClone(sampleWorkbook);
    const store = createWorkbookStore(own, counterIdentity());
    own.name = 'Changed outside';
    expect(store.getState()).toEqual({ workbook: sampleWorkbook, undo: [], redo: [] });
    expect(store.getInitialState()).toBe(store.getState());
  });

  it('refuses a workbook that is not valid', () => {
    const broken = { ...sampleWorkbook, schemaVersion: 2 } as unknown as Workbook;
    expect(() => createWorkbookStore(broken, counterIdentity())).toThrow();
  });

  it('keeps its state frozen, so nothing can change it in place', () => {
    const store = newStore();
    store.dispatch(setQuantity('2', '4'));
    const { workbook, undo } = store.getState();
    expect(() => {
      workbook.name = 'Edited';
    }).toThrow(TypeError);
    expect(() => {
      workbook.tables.pop();
    }).toThrow(TypeError);
    const cell = workbook.tables[1]?.cells[1];
    expect(() => {
      if (cell !== undefined) cell.value = { type: 'number', value: '0' };
    }).toThrow(TypeError);
    expect(Object.isFrozen(undo[0]?.inverses[0])).toBe(true);
    expect(store.getState().workbook.name).toBe('Sample order');
  });

  it('dispatch applies the change and notifies subscribers', () => {
    const store = newStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const before = store.getState();
    expect(store.dispatch(setQuantity('2', '4'))).toEqual({
      ok: true,
      applied: [setQuantity('2', '4')],
    });
    expect(selectCell(CellId.parse('order-quantity-1'))(store.getState())?.value).toEqual({
      type: 'number',
      value: '4',
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(store.getState(), before);
  });

  it('shares the tables a change does not touch', () => {
    const store = newStore();
    const [prices] = store.getState().workbook.tables;
    store.dispatch(setQuantity('2', '4'));
    expect(store.getState().workbook.tables[0]).toBe(prices);
  });

  it('a change that does not apply leaves the state alone and notifies nobody', () => {
    const store = newStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const before = store.getState();
    expect(store.dispatch(setQuantity('7', '8'))).toEqual({
      ok: false,
      error: { code: 'Conflict', field: 'from' },
    });
    expect(store.getState()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it('undo and redo go back and forth', () => {
    const store = newStore();
    store.dispatch(setQuantity('2', '4'));
    store.dispatch(renamePrices('Prices', 'Menu'));
    const done = store.getState().workbook;

    expect(store.undo().ok).toBe(true);
    expect(store.getState().workbook.tables[0]?.name).toBe('Prices');
    expect(store.undo().ok).toBe(true);
    expect(store.getState().workbook).toEqual(sampleWorkbook);
    expect(store.undo()).toEqual({ ok: false, error: { code: 'NothingToUndo' } });

    expect(store.redo().ok).toBe(true);
    expect(store.redo().ok).toBe(true);
    expect(store.getState().workbook).toEqual(done);
    expect(store.redo()).toEqual({ ok: false, error: { code: 'NothingToRedo' } });
  });

  it('dispatchAll applies one action of several operations, undone in one step', () => {
    const store = newStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const batch = [setQuantity('2', '4'), renamePrices('Prices', 'Menu')];
    expect(store.dispatchAll(batch)).toEqual({ ok: true, applied: batch });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getState().workbook.tables[0]?.name).toBe('Menu');
    expect(store.undo().ok).toBe(true);
    expect(store.getState().workbook).toEqual(sampleWorkbook);
    expect(store.dispatchAll([setQuantity('2', '4'), setQuantity('7', '8')]).ok).toBe(false);
    expect(store.getState().workbook).toEqual(sampleWorkbook);
  });

  it('unsubscribing stops notifications', () => {
    const store = newStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();
    store.dispatch(setQuantity('2', '4'));
    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps the history in the store only: a new store starts without one', () => {
    const first = newStore();
    first.dispatch(setQuantity('2', '4'));
    const second = newStore();
    expect(selectCanUndo(first.getState())).toBe(true);
    expect(selectCanUndo(second.getState())).toBe(false);
    expect(second.getState().workbook).toEqual(sampleWorkbook);
  });
});

describe('changes from elsewhere and local changes', () => {
  it('reports the operations of dispatch, undo and redo to the local change listeners', () => {
    const store = newStore();
    const seen: string[][] = [];
    const stop = store.onLocalChange((operations) => {
      seen.push(operations.map((operation) => operation.kind));
    });
    store.dispatchAll([setQuantity('2', '4'), renamePrices('Prices', 'Price list')]);
    store.undo();
    store.redo();
    store.dispatch(setQuantity('9', '10'));
    expect(seen).toEqual([
      ['setCellValue', 'renameTable'],
      ['renameTable', 'setCellValue'],
      ['setCellValue', 'renameTable'],
    ]);
    stop();
    store.undo();
    expect(seen).toHaveLength(3);
  });

  it('applies changes from elsewhere all or none, not undoable and not reported', () => {
    const store = newStore();
    const listener = vi.fn();
    store.onLocalChange(listener);
    store.dispatch(setQuantity('2', '4'));
    listener.mockClear();

    const renamed = store.applyExternal([renamePrices('Prices', 'Price list')]);
    expect(renamed.ok).toBe(true);
    expect(store.getState().workbook.tables[0]?.name).toBe('Price list');
    expect(store.getState().undo).toHaveLength(1);
    expect(listener).not.toHaveBeenCalled();

    const before = store.getState();
    const refused = store.applyExternal([
      renamePrices('Price list', 'Prices'),
      renamePrices('Nope', 'X'),
    ]);
    expect(refused.ok).toBe(false);
    expect(store.getState()).toBe(before);
    // The local change is still the one undo reverses.
    expect(store.undo().ok).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('selectors', () => {
  const state = newStore().getState();

  it('read the workbook, its name and its tables', () => {
    expect(selectWorkbook(state)).toBe(state.workbook);
    expect(selectWorkbookName(state)).toBe('Sample order');
    expect(selectTables(state)).toBe(state.workbook.tables);
  });

  it('find a table or a cell by ID, returning the stored object', () => {
    expect(selectTable(TableId.parse('order'))(state)).toBe(state.workbook.tables[1]);
    expect(selectTable(TableId.parse('missing'))(state)).toBeUndefined();
    expect(selectCell(CellId.parse('prices-unit-2'))(state)).toBe(
      state.workbook.tables[0]?.cells[3],
    );
    expect(selectCell(CellId.parse('missing'))(state)).toBeUndefined();
  });

  it('tell whether undo and redo are possible', () => {
    const store = newStore();
    expect([selectCanUndo(store.getState()), selectCanRedo(store.getState())]).toEqual([
      false,
      false,
    ]);
    store.dispatch(setQuantity('2', '4'));
    expect([selectCanUndo(store.getState()), selectCanRedo(store.getState())]).toEqual([
      true,
      false,
    ]);
    store.undo();
    expect([selectCanUndo(store.getState()), selectCanRedo(store.getState())]).toEqual([
      false,
      true,
    ]);
  });
});

describe('identitySource', () => {
  it('makes operation IDs and UTC timestamps checked by the contracts', () => {
    const next = identitySource(
      () => 'abc-123',
      () => new Date('2026-12-23T10:00:00.250Z'),
    );
    expect(next()).toEqual({ id: 'abc-123', at: '2026-12-23T10:00:00.250Z' });
  });

  it('refuses an ID the contracts do not allow', () => {
    expect(() =>
      identitySource(
        () => 'not an id',
        () => new Date(NOW),
      )(),
    ).toThrow();
  });

  it('in the browser uses a random UUID and the current time', () => {
    const first = browserIdentity();
    const second = browserIdentity();
    expect(first.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.id).not.toBe(second.id);
    expect(Number.isNaN(Date.parse(first.at))).toBe(false);
  });
});

describe('deepFreeze', () => {
  it('freezes nested objects and arrays and returns the same value', () => {
    const value = { list: [{ a: 1 }], inner: { b: 'x' } };
    expect(deepFreeze(value)).toBe(value);
    expect(Object.isFrozen(value.list[0])).toBe(true);
    expect(Object.isFrozen(value.inner)).toBe(true);
  });

  it('leaves primitives and null alone', () => {
    expect(deepFreeze(3)).toBe(3);
    expect(deepFreeze(null)).toBeNull();
  });
});
