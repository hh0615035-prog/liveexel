import type { CellValue, ColumnType } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { translatorFor } from '../i18n/translate.js';
import { copyRange, pasteEdits } from './copy-paste.js';
import type { GridColumn, GridRow } from './types.js';
import { BOOLEAN_WORDS, cellWordsOf } from './words.js';

const words = cellWordsOf(translatorFor('en'));
const TYPES: readonly ColumnType[] = ['text', 'number', 'boolean'];
const columns: GridColumn[] = TYPES.map((type, index) => ({
  id: `c${String(index)}`,
  name: type,
  type,
  width: 100,
}));
const rows: GridRow[] = [0, 1, 2, 3].map((index) => ({ id: `r${String(index)}` }));

/** r<row> / c0: "t<row>", c1: the row number, c2: whether the row is even. */
const valueAt = (rowId: string, columnId: string): CellValue => {
  const row = Number(rowId.slice(1));
  if (columnId === 'c0') return { type: 'text', value: `t${String(row)}` };
  if (columnId === 'c1') return { type: 'number', value: String(row) };
  return { type: 'boolean', value: row % 2 === 0 };
};
const paste = (text: string, range = { top: 0, left: 0, bottom: 0, right: 0 }) =>
  pasteEdits(text, range, columns, rows, valueAt, BOOLEAN_WORDS);

describe('copyRange', () => {
  it('copies a range as TSV, row by row', () => {
    expect(copyRange({ top: 1, left: 0, bottom: 2, right: 2 }, columns, rows, valueAt, words)).toBe(
      't1\t1\tFALSE\r\nt2\t2\tTRUE',
    );
  });

  it('copies one cell without a line break', () => {
    expect(copyRange({ top: 3, left: 1, bottom: 3, right: 1 }, columns, rows, valueAt, words)).toBe(
      '3',
    );
  });

  it('keeps formula-looking text as text and quotes awkward cells', () => {
    const tricky = (): CellValue => ({ type: 'text', value: '=HYPERLINK("x")\tok' });
    expect(copyRange({ top: 0, left: 0, bottom: 0, right: 0 }, columns, rows, tricky, words)).toBe(
      '"\'=HYPERLINK(""x"")\tok"',
    );
  });
});

describe('pasteEdits', () => {
  it('pastes a block from the top-left cell of the selection, parsed by column type', () => {
    const result = paste('a\t10\r\nb\t20\r\n', { top: 1, left: 0, bottom: 3, right: 2 });
    expect(result.edits).toEqual([
      { rowId: 'r1', columnId: 'c0', value: { type: 'text', value: 'a' } },
      { rowId: 'r1', columnId: 'c1', value: { type: 'number', value: '10' } },
      { rowId: 'r2', columnId: 'c0', value: { type: 'text', value: 'b' } },
      { rowId: 'r2', columnId: 'c1', value: { type: 'number', value: '20' } },
    ]);
    expect(result.area).toEqual({ top: 1, left: 0, bottom: 2, right: 1 });
    expect(result.skipped).toBe(0);
  });

  it('cuts the block at the grid edges', () => {
    const result = paste('1\tTRUE\textra\r\n2\tFALSE\textra', {
      top: 3,
      left: 1,
      bottom: 3,
      right: 1,
    });
    expect(result.area).toEqual({ top: 3, left: 1, bottom: 3, right: 2 });
    expect(result.edits).toEqual([
      { rowId: 'r3', columnId: 'c1', value: { type: 'number', value: '1' } },
      { rowId: 'r3', columnId: 'c2', value: { type: 'boolean', value: true } },
    ]);
  });

  it('fills the whole selection with one pasted value', () => {
    const result = paste('7\r\n', { top: 0, left: 1, bottom: 3, right: 1 });
    expect(result.area).toEqual({ top: 0, left: 1, bottom: 3, right: 1 });
    expect(result.edits.map((edit) => edit.rowId)).toEqual(['r0', 'r1', 'r2', 'r3']);
    expect(result.edits.every((edit) => edit.value.type === 'number')).toBe(true);
  });

  it('skips values that do not fit the column type, and counts them', () => {
    const result = paste('x\tnot a number\tmaybe');
    expect(result.edits).toEqual([
      { rowId: 'r0', columnId: 'c0', value: { type: 'text', value: 'x' } },
    ]);
    expect(result.skipped).toBe(2);
  });

  it('leaves out cells that would not change', () => {
    expect(paste('t0\t0\tTRUE').edits).toEqual([]);
  });

  it('clears cells for empty pasted fields', () => {
    expect(paste('\t').edits).toEqual([
      { rowId: 'r0', columnId: 'c0', value: { type: 'empty' } },
      { rowId: 'r0', columnId: 'c1', value: { type: 'empty' } },
    ]);
  });

  it('pastes nothing for empty clipboard text', () => {
    expect(paste('')).toEqual({ edits: [], skipped: 0, area: undefined });
  });

  it('round-trips a copied range', () => {
    const range = { top: 0, left: 0, bottom: 3, right: 2 };
    const text = copyRange(range, columns, rows, valueAt, words);
    expect(pasteEdits(text, range, columns, rows, valueAt, BOOLEAN_WORDS)).toEqual({
      edits: [],
      skipped: 0,
      area: range,
    });
  });
});
