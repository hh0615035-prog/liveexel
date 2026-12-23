import { CellId, CellReference, maxNameLength } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { translate, type Translate } from '../i18n/translate.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { pickAt, positionOf, referenceText, startPosition, withTable } from './reference.js';

const t: Translate = (key, params) => translate('en', key, params);
const EDITED = CellId.parse('order-total-4');
const ref = (id: string, label = id) => CellReference.parse({ kind: 'cell', id, label });

const renamed = {
  ...sampleWorkbook,
  tables: sampleWorkbook.tables.map((table) =>
    table.id === 'prices'
      ? {
          ...table,
          name: 'Menu',
          columns: table.columns.map((column) =>
            column.id === 'prices-unit' ? { ...column, name: 'Cost' } : column,
          ),
        }
      : table,
  ),
};

describe('picking a cell', () => {
  it('stores a stable-ID reference labelled Table.Field, row N, typed by its column', () => {
    expect(
      pickAt(
        sampleWorkbook,
        { tableId: 'prices', rowId: 'prices-r2', columnId: 'prices-unit' },
        EDITED,
        t,
      ),
    ).toEqual({
      ok: true,
      ref: { kind: 'cell', id: 'prices-unit-2', label: 'Prices.Unit price, row 2' },
      type: 'currency',
    });
  });

  it('shortens a long label to the name limit', () => {
    const long = {
      ...sampleWorkbook,
      tables: sampleWorkbook.tables.map((table) =>
        table.id === 'prices' ? { ...table, name: 'P'.repeat(maxNameLength) } : table,
      ),
    };
    const picked = pickAt(
      long,
      { tableId: 'prices', rowId: 'prices-r1', columnId: 'prices-item' },
      undefined,
      t,
    );
    if (!picked.ok) throw new Error('expected a reference');
    expect(picked.ref.label).toHaveLength(maxNameLength);
    expect(picked.ref.label.endsWith('…')).toBe(true);
  });

  it('refuses a position where no cell is stored yet', () => {
    expect(
      pickAt(
        sampleWorkbook,
        { tableId: 'order', rowId: 'order-r4', columnId: 'order-quantity' },
        EDITED,
        t,
      ),
    ).toEqual({ ok: false, problem: 'empty' });
  });

  it('refuses the cell being edited', () => {
    expect(
      pickAt(
        sampleWorkbook,
        { tableId: 'order', rowId: 'order-r4', columnId: 'order-total' },
        EDITED,
        t,
      ),
    ).toEqual({ ok: false, problem: 'own' });
  });

  it('refuses a table, row or column that is not there', () => {
    const gone = (position: { tableId: string; rowId: string; columnId: string }) =>
      pickAt(sampleWorkbook, position, EDITED, t);
    expect(gone({ tableId: 'nope', rowId: 'order-r1', columnId: 'order-total' })).toEqual({
      ok: false,
      problem: 'gone',
    });
    expect(gone({ tableId: 'order', rowId: 'nope', columnId: 'order-total' })).toMatchObject({
      problem: 'gone',
    });
    expect(gone({ tableId: 'order', rowId: 'order-r1', columnId: 'nope' })).toMatchObject({
      problem: 'gone',
    });
  });
});

describe('showing a reference', () => {
  it('finds where a referenced cell is now', () => {
    expect(positionOf(sampleWorkbook, ref('order-quantity-2'))).toEqual({
      tableId: 'order',
      rowId: 'order-r2',
      columnId: 'order-quantity',
    });
    expect(positionOf(sampleWorkbook, ref('gone'))).toBeUndefined();
  });

  it('reads a reference by the current names, so renames show at once', () => {
    const unit = ref('prices-unit-1', 'Prices.Unit price, row 1');
    expect(referenceText(sampleWorkbook, unit, t)).toBe('Prices.Unit price, row 1');
    expect(referenceText(renamed, unit, t)).toBe('Menu.Cost, row 1');
  });

  it('keeps the stored label of a cell that is gone, marked as deleted', () => {
    expect(referenceText(sampleWorkbook, ref('gone', 'Old.Field, row 9'), t)).toBe(
      t('schema.reference.gone', { label: 'Old.Field, row 9' }),
    );
  });
});

describe('where picking starts', () => {
  it('starts at the referenced cell, else at the first table’s first cell', () => {
    expect(startPosition(sampleWorkbook, ref('order-total-3'))).toEqual({
      tableId: 'order',
      rowId: 'order-r3',
      columnId: 'order-total',
    });
    const first = { tableId: 'prices', rowId: 'prices-r1', columnId: 'prices-item' };
    expect(startPosition(sampleWorkbook, ref('gone'))).toEqual(first);
    expect(startPosition(sampleWorkbook, undefined)).toEqual(first);
    expect(startPosition({ ...sampleWorkbook, tables: [] }, undefined)).toBeUndefined();
  });

  it('moves to another table’s first row and column, and stays for the same or no table', () => {
    const at = { tableId: 'order', rowId: 'order-r3', columnId: 'order-total' };
    expect(withTable(sampleWorkbook, at, 'prices')).toEqual({
      tableId: 'prices',
      rowId: 'prices-r1',
      columnId: 'prices-item',
    });
    expect(withTable(sampleWorkbook, at, 'order')).toBe(at);
    expect(withTable(sampleWorkbook, at, 'nope')).toBe(at);
  });
});
