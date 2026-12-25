import { maxUndoOperations, type Operation, type Table } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { createWorkbookStore } from '../workbook/store.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { counterIdentity } from '../workbook/test-kit.js';
import {
  NEW_COLUMN_WIDTH,
  changeColumnType,
  changedStyle,
  deleteColumn,
  deleteRow,
  editOperations,
  insertColumn,
  insertRow,
  mergeRange,
  mismatchedValues,
  renameColumn,
  renameRow,
  setColumnFormat,
  setCellSettings,
  setColumnWidth,
  setRowHeight,
  styleOperations,
  unmergeAt,
  type OperationMaker,
} from './commands.js';
import { tableModelOf } from './table-model.js';

const makerOf = (): OperationMaker => {
  let next = 0;
  return {
    identity: counterIdentity(),
    newId: () => {
      next += 1;
      return `new-${String(next)}`;
    },
  };
};

/** A store on the sample workbook, and the current model of one of its tables. */
const setup = () => {
  const store = createWorkbookStore(sampleWorkbook, counterIdentity());
  const maker = makerOf();
  const tableOf = (id: string): Table => {
    const table = store.getState().workbook.tables.find((candidate) => candidate.id === id);
    if (table === undefined) throw new Error(`no table ${id}`);
    return table;
  };
  const model = (id = 'prices') => tableModelOf(tableOf(id));
  const run = (operations: readonly (Operation | undefined)[]) => {
    const list = operations.filter((operation) => operation !== undefined);
    expect(list).toHaveLength(operations.length);
    const result = store.dispatchAll(list);
    expect(result.ok).toBe(true);
    return result;
  };
  return { store, maker, tableOf, model, run };
};

describe('tableModelOf', () => {
  it('gives the grid its columns, rows and cells by position, cached per table', () => {
    const { model } = setup();
    const prices = model();
    expect(model()).toBe(prices);
    expect(prices.columns).toEqual([
      { id: 'prices-item', name: 'Item', type: 'text', width: 160 },
      { id: 'prices-unit', name: 'Unit price', type: 'currency', width: 120 },
    ]);
    expect(prices.rows).toEqual([{ id: 'prices-r1' }, { id: 'prices-r2' }, { id: 'prices-r3' }]);
    expect(prices.valueAt('prices-r2', 'prices-item')).toEqual({ type: 'text', value: 'Tea' });
    expect(prices.valueAt('nowhere', 'prices-item')).toEqual({ type: 'empty' });
    expect(prices.styleAt('prices-r2', 'prices-item')).toBeUndefined();
    expect(prices.cellAt('prices-r1', 'prices-unit')?.id).toBe('prices-unit-1');
    expect(prices.rowIndex.get('prices-r3')).toBe(2);
    expect(prices.columnIndex.get('prices-unit')).toBe(1);
    expect(prices.merges).toEqual([]);
  });
});

describe('cell edits', () => {
  it('creates a cell for a new value, changes one, and removes a cleared blank cell', () => {
    const { model, maker, run, store } = setup();
    run([insertRow(model(), 3, maker)]);
    const created = editOperations(
      model(),
      [{ rowId: 'new-1', columnId: 'prices-item', value: { type: 'text', value: 'Pie' } }],
      maker,
    );
    expect(created).toMatchObject([
      { kind: 'setCellValue', presence: 'create', cell: { cellId: 'new-2', rowId: 'new-1' } },
    ]);
    run(created);
    const changed = editOperations(
      model(),
      [{ rowId: 'new-1', columnId: 'prices-item', value: { type: 'text', value: 'Tart' } }],
      maker,
    );
    expect(changed).toMatchObject([{ presence: 'existing', from: { value: 'Pie' } }]);
    run(changed);
    const cleared = editOperations(
      model(),
      [{ rowId: 'new-1', columnId: 'prices-item', value: { type: 'empty' } }],
      maker,
    );
    expect(cleared).toMatchObject([{ presence: 'remove', to: { type: 'empty' } }]);
    run(cleared);
    expect(model().cellAt('new-1', 'prices-item')).toBeUndefined();
    expect(store.getState().undo).toHaveLength(4);
  });

  it('skips unchanged values and empty values for empty positions', () => {
    const { model, maker } = setup();
    expect(
      editOperations(
        model(),
        [
          { rowId: 'prices-r1', columnId: 'prices-item', value: { type: 'text', value: 'Coffee' } },
          { rowId: 'nowhere', columnId: 'prices-item', value: { type: 'empty' } },
        ],
        maker,
      ),
    ).toEqual([]);
  });

  it('keeps a cleared cell that still has a style', () => {
    const { model, maker, run } = setup();
    const range = { top: 0, left: 0, bottom: 0, right: 0 };
    run(styleOperations(model(), range, { font: 'serif' }, maker));
    const cleared = editOperations(
      model(),
      [{ rowId: 'prices-r1', columnId: 'prices-item', value: { type: 'empty' } }],
      maker,
    );
    expect(cleared).toMatchObject([{ presence: 'existing' }]);
  });
});

describe('styles', () => {
  it('changes, keeps and clears style fields', () => {
    expect(changedStyle(undefined, { font: 'mono' })).toEqual({ font: 'mono' });
    expect(changedStyle({ bold: true, font: 'mono' }, { font: null, border: 'thin' })).toEqual({
      bold: true,
      border: 'thin',
    });
    expect(changedStyle({ radius: 'large' }, { radius: null })).toBeNull();
    expect(changedStyle({ radius: 'large' }, {})).toEqual({ radius: 'large' });
  });

  it('styles a range in one undo step, creating cells for empty positions', () => {
    const { model, maker, run, store } = setup();
    run([insertColumn(model(), 2, 'Notes', 'text', maker)]);
    const change = { backgroundColor: '#FFF3BF', border: 'thick', radius: 'small' } as const;
    const operations = styleOperations(
      model(),
      { top: 0, left: 1, bottom: 1, right: 2 },
      change,
      maker,
    );
    expect(
      operations.map((operation) => operation.kind === 'setCellStyle' && operation.presence),
    ).toEqual(['existing', 'create', 'existing', 'create']);
    run(operations);
    expect(model().styleAt('prices-r2', 'new-1')).toEqual(change);
    expect(model().styleAt('prices-r1', 'prices-unit')).toEqual(change);
    expect(store.getState().undo).toHaveLength(2);
    // Again: nothing changes, so nothing to do.
    expect(
      styleOperations(model(), { top: 0, left: 1, bottom: 1, right: 2 }, change, maker),
    ).toEqual([]);
    store.undo();
    expect(model().styleAt('prices-r1', 'prices-unit')).toBeUndefined();
    expect(model().cellAt('prices-r2', 'new-1')).toBeUndefined();
  });

  it('removes a style-only cell when its style is cleared, and skips covered cells', () => {
    const { model, maker, run } = setup();
    run([insertColumn(model(), 2, 'Notes', 'text', maker)]);
    const one = { top: 0, left: 2, bottom: 0, right: 2 };
    run(styleOperations(model(), one, { font: 'serif' }, maker));
    expect(styleOperations(model(), one, { font: null }, maker)).toMatchObject([
      { presence: 'remove', to: null },
    ]);
    run([mergeRange(model(), { top: 1, left: 2, bottom: 2, right: 2 }, maker)]);
    expect(
      styleOperations(model(), { top: 1, left: 2, bottom: 2, right: 2 }, { font: 'mono' }, maker),
    ).toHaveLength(1);
  });
});

describe('rows', () => {
  it('inserts, names, sizes and deletes rows, each undoable', () => {
    const { model, maker, run, store } = setup();
    run([insertRow(model(), 0, maker)]);
    expect(model().rows[0]).toEqual({ id: 'new-1' });
    run([renameRow(model(), 0, 'Header', maker), setRowHeight(model(), 0, 44, maker)]);
    expect(model().rows[0]).toEqual({ id: 'new-1', height: 44, name: 'Header' });
    run([renameRow(model(), 0, null, maker), setRowHeight(model(), 0, null, maker)]);
    expect(model().rows[0]).toEqual({ id: 'new-1' });
    const remove = deleteRow(model(), 1, maker);
    expect(remove).toMatchObject({ kind: 'removeRow', index: 1, row: { id: 'prices-r1' } });
    expect(remove?.kind === 'removeRow' && remove.cells.map((cell) => cell.id)).toEqual([
      'prices-item-1',
      'prices-unit-1',
    ]);
    run([remove]);
    expect(model().rows.map((row) => row.id)).toEqual(['new-1', 'prices-r2', 'prices-r3']);
    store.undo();
    expect(model().valueAt('prices-r1', 'prices-item')).toEqual({ type: 'text', value: 'Coffee' });
  });

  it('gives nothing for a row that is not there', () => {
    const { model, maker } = setup();
    expect(deleteRow(model(), 3, maker)).toBeUndefined();
    expect(renameRow(model(), 3, 'x', maker)).toBeUndefined();
    expect(setRowHeight(model(), -1, 30, maker)).toBeUndefined();
  });
});

describe('cell settings', () => {
  const live = { rowId: 'order-r1', columnId: 'order-total' } as const;
  const settings = {
    paused: true,
    triggerOnDependencyChange: false,
    webhookTrigger: false,
    historyEnabled: false,
    schedule: { type: 'daily', time: '06:00', timeZone: 'Europe/Berlin' },
    changeThresholdPercent: 1,
  } as const;
  const cellOf = (store: ReturnType<typeof setup>['store']) =>
    store
      .getState()
      .workbook.tables.find((table) => table.id === 'order')
      ?.cells.find((cell) => cell.id === 'order-total-1');

  it('stores new settings with one undoable setCellSettings operation', () => {
    const { store, maker, model, run } = setup();
    const operation = setCellSettings(model('order'), live.rowId, live.columnId, settings, maker);
    expect(operation).toMatchObject({
      kind: 'setCellSettings',
      cell: { tableId: 'order', cellId: 'order-total-1', ...live },
      presence: 'existing',
      from: null,
      to: settings,
    });
    run([operation]);
    expect(cellOf(store)?.settings).toEqual(settings);
    store.undo();
    expect(cellOf(store)?.settings).toBeUndefined();
  });

  it('changes nothing for the same settings or an empty position', () => {
    const { maker, model, run } = setup();
    run([setCellSettings(model('order'), live.rowId, live.columnId, settings, maker)]);
    expect(
      setCellSettings(model('order'), live.rowId, live.columnId, settings, maker),
    ).toBeUndefined();
    expect(
      setCellSettings(model('order'), 'no-row', live.columnId, settings, maker),
    ).toBeUndefined();
  });
});

describe('columns', () => {
  it('inserts, renames, sizes, formats, retypes and deletes columns', () => {
    const { model, maker, run } = setup();
    run([insertColumn(model(), 1, 'Code', 'number', maker)]);
    expect(model().columns[1]).toEqual({
      id: 'new-1',
      name: 'Code',
      type: 'number',
      width: NEW_COLUMN_WIDTH,
    });
    run([
      renameColumn(model(), 1, 'SKU', maker),
      setColumnWidth(model(), 1, 90, maker),
      setColumnFormat(model(), 1, '0.00', maker),
      changeColumnType(model(), 1, 'text', maker),
    ]);
    expect(model().columns[1]).toEqual({
      id: 'new-1',
      name: 'SKU',
      type: 'text',
      width: 90,
      format: '0.00',
    });
    run([setColumnFormat(model(), 1, null, maker)]);
    expect(model().columns[1]?.format).toBeUndefined();
    const remove = deleteColumn(model(), 2, maker);
    expect(remove?.kind === 'removeColumn' && remove.cells).toHaveLength(3);
    run([remove]);
    expect(model().columns.map((column) => column.id)).toEqual(['prices-item', 'new-1']);
  });

  it('records the current state as `from`, so a stale change is refused', () => {
    const { model, maker, run, store } = setup();
    const stale = renameColumn(model(), 0, 'Product', maker);
    run([renameColumn(model(), 0, 'Name', maker)]);
    expect(stale).toMatchObject({ from: 'Item', to: 'Product' });
    expect(store.dispatchAll(stale === undefined ? [] : [stale])).toMatchObject({
      ok: false,
      error: { code: 'Conflict' },
    });
  });

  it('gives nothing for a column that is not there', () => {
    const { model, maker } = setup();
    expect(deleteColumn(model(), 2, maker)).toBeUndefined();
    expect(renameColumn(model(), 2, 'x', maker)).toBeUndefined();
    expect(changeColumnType(model(), 2, 'text', maker)).toBeUndefined();
    expect(setColumnWidth(model(), 2, 50, maker)).toBeUndefined();
    expect(setColumnFormat(model(), 2, null, maker)).toBeUndefined();
  });

  it('counts the stored values a new type would not match', () => {
    const { model, maker, run } = setup();
    // A styled cell with no value matches every type.
    run([insertRow(model(), 3, maker)]);
    run(
      styleOperations(model(), { top: 3, left: 1, bottom: 3, right: 1 }, { font: 'mono' }, maker),
    );
    expect(model().cellAt('new-1', 'prices-unit')?.value).toEqual({ type: 'empty' });
    expect(mismatchedValues(model(), 1, 'number')).toBe(3);
    expect(mismatchedValues(model(), 1, 'currency')).toBe(0);
    expect(mismatchedValues(model('order'), 1, 'text')).toBe(3);
    expect(mismatchedValues(model(), 5, 'text')).toBe(0);
  });
});

describe('merges', () => {
  it('merges a range by row and column IDs, and unmerges it from any of its cells', () => {
    const { model, maker, run, store } = setup();
    run([insertColumn(model(), 2, 'Notes', 'text', maker)]);
    const merge = mergeRange(model(), { top: 1, left: 2, bottom: 2, right: 2 }, maker);
    expect(merge).toMatchObject({
      kind: 'mergeCells',
      range: {
        topRowId: 'prices-r2',
        leftColumnId: 'new-1',
        bottomRowId: 'prices-r3',
        rightColumnId: 'new-1',
      },
    });
    run([merge]);
    expect(model().merges).toEqual([{ top: 1, left: 2, bottom: 2, right: 2 }]);
    expect(unmergeAt(model(), 0, 2, maker)).toBeUndefined();
    run([unmergeAt(model(), 2, 2, maker)]);
    expect(model().merges).toEqual([]);
    store.undo();
    expect(model().merges).toHaveLength(1);
  });

  it('is refused by the engine over cells with a schema', () => {
    const { model, maker, store } = setup();
    const merge = mergeRange(model('order'), { top: 0, left: 1, bottom: 0, right: 2 }, maker);
    expect(store.dispatchAll(merge === undefined ? [] : [merge])).toMatchObject({
      ok: false,
      error: { code: 'MergeBlocked', reason: 'schema', cellId: 'order-total-1' },
    });
  });

  it('gives nothing for a range outside the table', () => {
    const { model, maker } = setup();
    expect(mergeRange(model(), { top: 0, left: 0, bottom: 5, right: 1 }, maker)).toBeUndefined();
  });
});

describe('one action is one undo step', () => {
  it('counts towards the undo limit once', () => {
    const { model, maker, run, store } = setup();
    for (let index = 0; index < maxUndoOperations + 5; index += 1) {
      run(
        styleOperations(
          model(),
          { top: 0, left: 0, bottom: 2, right: 1 },
          { font: index % 2 === 0 ? 'serif' : 'mono' },
          maker,
        ),
      );
    }
    expect(store.getState().undo).toHaveLength(maxUndoOperations);
    expect(store.getState().undo[0]?.operations).toHaveLength(6);
  });
});
