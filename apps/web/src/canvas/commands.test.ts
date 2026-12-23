import type { Table } from '@livetables/contracts';
import { analyzeChange } from '@livetables/engine';
import { describe, expect, it } from 'vitest';
import { translatorFor } from '../i18n/translate.js';
import type { OperationMaker } from '../table/commands.js';
import { emptyWorkbook } from '../workbook/empty-workbook.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity } from '../workbook/test-kit.js';
import {
  NEW_TABLE_COLUMNS,
  NEW_TABLE_ROWS,
  NEW_TABLE_SIZE,
  addTable,
  moveTable,
  newTable,
  nextTableName,
  removeTable,
  renameTable,
} from './commands.js';

const t = translatorFor('en');
const tableName = (number: number) => t('canvas.table.defaultName', { number });
const columnName = (number: number) => t('table.insertColumn.defaultName', { number });

const makerOf = (): OperationMaker => {
  let next = 0;
  return {
    identity: counterIdentity(),
    newId: () => {
      next += 1;
      return `id-${String(next)}`;
    },
  };
};

const setup = (workbook = sampleWorkbook) => {
  const store = createWorkbookStore(workbook, counterIdentity());
  const maker = makerOf();
  const current = () => store.getState().workbook;
  const tableOf = (id: string): Table | undefined =>
    current().tables.find((table) => table.id === id);
  return { store, maker, current, tableOf };
};

describe('nextTableName', () => {
  it('counts on from the number of tables, past names already taken', () => {
    expect(
      nextTableName(
        emptyWorkbook('W', () => 'w'),
        tableName,
      ),
    ).toBe('Table 1');
    expect(nextTableName(sampleWorkbook, tableName)).toBe('Table 3');
    const taken = {
      ...sampleWorkbook,
      tables: sampleWorkbook.tables.map((table, index) => ({
        ...table,
        name: `Table ${String(index + 3)}`,
      })),
    };
    expect(nextTableName(taken, tableName)).toBe('Table 5');
  });
});

describe('adding a table', () => {
  it('builds an empty table of text columns and empty rows at a position', () => {
    const table = newTable('Costs', { x: 12, y: -40 }, makerOf(), columnName);
    expect(table.name).toBe('Costs');
    expect(table.position).toEqual({ x: 12, y: -40 });
    expect(table.size).toEqual(NEW_TABLE_SIZE);
    expect(table.columns.map((column) => [column.name, column.type])).toEqual([
      ['Column 1', 'text'],
      ['Column 2', 'text'],
      ['Column 3', 'text'],
    ]);
    expect(table.columns).toHaveLength(NEW_TABLE_COLUMNS);
    expect(table.rows).toHaveLength(NEW_TABLE_ROWS);
    expect(table.cells).toEqual([]);
    const ids = [table.id, ...table.columns.map((c) => c.id), ...table.rows.map((r) => r.id)];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('adds it after the other tables, as one undoable operation', () => {
    const { store, maker, current, tableOf } = setup();
    const table = newTable('Costs', { x: 0, y: 0 }, maker, columnName);
    const result = store.dispatch(addTable(current(), table, maker));
    expect(result.ok).toBe(true);
    expect(current().tables.map((each) => each.name)).toEqual(['Prices', 'Order', 'Costs']);
    expect(tableOf(table.id)).toEqual(table);
    store.undo();
    expect(current().tables).toHaveLength(2);
  });

  it('adds the first table to an empty workbook', () => {
    const { store, maker, current } = setup(emptyWorkbook('W', () => 'w'));
    const table = newTable(nextTableName(current(), tableName), { x: 0, y: 0 }, maker, columnName);
    expect(store.dispatch(addTable(current(), table, maker)).ok).toBe(true);
    expect(current().tables.map((each) => each.name)).toEqual(['Table 1']);
  });
});

describe('renaming, moving and deleting a table', () => {
  it('renames a table, and does nothing for the same name or a missing table', () => {
    const { store, maker, current, tableOf } = setup();
    expect(renameTable(current(), 'prices', 'Prices', maker)).toBeUndefined();
    expect(renameTable(current(), 'nope', 'X', maker)).toBeUndefined();
    const rename = renameTable(current(), 'prices', 'Price list', maker);
    expect(rename).toMatchObject({ kind: 'renameTable', from: 'Prices', to: 'Price list' });
    store.dispatch(rename!);
    expect(tableOf('prices')?.name).toBe('Price list');
  });

  it('moves a table, and does nothing when it stays put', () => {
    const { store, maker, current, tableOf } = setup();
    expect(moveTable(current(), 'prices', { x: 40, y: 40 }, maker)).toBeUndefined();
    expect(moveTable(current(), 'nope', { x: 1, y: 1 }, maker)).toBeUndefined();
    const move = moveTable(current(), 'prices', { x: 100, y: -20 }, maker);
    expect(move).toMatchObject({ from: { x: 40, y: 40 }, to: { x: 100, y: -20 } });
    store.dispatch(move!);
    expect(tableOf('prices')?.position).toEqual({ x: 100, y: -20 });
    store.undo();
    expect(tableOf('prices')?.position).toEqual({ x: 40, y: 40 });
  });

  it('refuses a stale move (the table moved in the meantime)', () => {
    const { store, maker, current } = setup();
    const stale = moveTable(current(), 'prices', { x: 1, y: 1 }, maker)!;
    store.dispatch(moveTable(current(), 'prices', { x: 2, y: 2 }, maker)!);
    expect(store.dispatch(stale)).toMatchObject({ ok: false, error: { code: 'Conflict' } });
  });

  it('deletes a table with its cells; analyzeChange warns about references to it', () => {
    const { store, maker, current, tableOf } = setup();
    expect(removeTable(current(), 'nope', maker)).toBeUndefined();
    const remove = removeTable(current(), 'prices', maker)!;
    const analysis = analyzeChange(current(), remove);
    expect(analysis.canApply).toBe(true);
    expect(
      analysis.diagnostics.filter((diagnostic) => diagnostic.code === 'BROKEN_REFERENCE'),
    ).toHaveLength(3);
    store.dispatch(remove);
    expect(tableOf('prices')).toBeUndefined();
    store.undo();
    expect(tableOf('prices')).toEqual(sampleWorkbook.tables[0]);
  });

  it('deletes the second table by its own index', () => {
    const { store, maker, current } = setup();
    store.dispatch(removeTable(current(), 'order', maker)!);
    expect(current().tables.map((table) => table.id)).toEqual(['prices']);
  });
});
