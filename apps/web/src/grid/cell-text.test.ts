import { CellValue, type ColumnType } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { translatorFor } from '../i18n/translate.js';
import {
  copyText,
  decimalOf,
  displayText,
  editText,
  parseCellInput,
  sameValue,
} from './cell-text.js';
import { BOOLEAN_WORDS, cellWordsOf } from './words.js';

const words = cellWordsOf(translatorFor('en'));
const parse = (text: string, type: ColumnType) => parseCellInput(text, type, BOOLEAN_WORDS);
const value = (text: string, type: ColumnType) => {
  const result = parse(text, type);
  if (!result.ok) throw new Error(`expected a value for ${JSON.stringify(text)}`);
  return result.value;
};

describe('editText and displayText', () => {
  it.each<[CellValue, string]>([
    [{ type: 'empty' }, ''],
    [{ type: 'number', value: '-12.50' }, '-12.50'],
    [{ type: 'text', value: '<b>not markup</b>' }, '<b>not markup</b>'],
    [{ type: 'boolean', value: true }, 'TRUE'],
    [{ type: 'boolean', value: false }, 'FALSE'],
    [{ type: 'datetime', value: '2026-12-23T10:00:00Z' }, '2026-12-23T10:00:00Z'],
    [{ type: 'currency', amount: '12.6', currency: 'USD' }, '12.6 USD'],
    [{ type: 'json', value: { a: [1, 'x'] } }, '{"a":[1,"x"]}'],
    [{ type: 'array', items: [{ type: 'empty' }, { type: 'empty' }] }, 'List (2)'],
  ])('%j → %s', (cell, text) => {
    expect(editText(cell, words)).toBe(text);
    expect(displayText(cell, words)).toBe(text);
  });

  it('uses the active language for words', () => {
    const russian = cellWordsOf(translatorFor('ru'));
    expect(displayText({ type: 'boolean', value: true }, russian)).toBe('ИСТИНА');
    expect(displayText({ type: 'array', items: [] }, cellWordsOf(translatorFor('es')))).toBe(
      'Lista (0)',
    );
  });
});

describe('copyText', () => {
  it.each([
    ['=SUM(A1:A2)', "'=SUM(A1:A2)"],
    ['+1+1', "'+1+1"],
    ['-cmd', "'-cmd"],
    ['@SUM(1)', "'@SUM(1)"],
    ['\tx', "'\tx"],
    ['\rx', "'\rx"],
    ['plain', 'plain'],
    ['a=b', 'a=b'],
  ])('text %j is copied as %j', (text, copied) => {
    expect(copyText({ type: 'text', value: text }, words)).toBe(copied);
  });

  it('leaves plain numbers alone, but not other values that look like formulas', () => {
    expect(copyText({ type: 'number', value: '-5' }, words)).toBe('-5');
    expect(copyText({ type: 'number', value: '-5.25' }, words)).toBe('-5.25');
    expect(copyText({ type: 'currency', amount: '-5', currency: 'USD' }, words)).toBe("'-5 USD");
    expect(copyText({ type: 'json', value: -5 }, words)).toBe('-5');
  });
});

describe('decimalOf', () => {
  it.each([
    ['12.5', '12.5'],
    ['12,5', '12.5'],
    [' +007 ', '7'],
    ['-0.50', '-0.50'],
    ['1 234,5', '1234.5'],
    ['1\u00A0234', '1234'],
    ['0', '0'],
    ['000', '0'],
  ])('%j → %s', (text, decimal) => {
    expect(decimalOf(text)).toBe(decimal);
  });

  it.each(['', '1e5', '12.', '.5', '1.2.3', '1,2,3', 'abc', '--1', 'Infinity', 'NaN', '0x10'])(
    'refuses %j',
    (text) => {
      expect(decimalOf(text)).toBeUndefined();
    },
  );
});

describe('parseCellInput', () => {
  it('clears the cell on empty text, whatever the type', () => {
    for (const type of [
      'text',
      'number',
      'boolean',
      'datetime',
      'currency',
      'json',
      'array',
    ] as const) {
      expect(parse('  ', type)).toEqual({ ok: true, value: { type: 'empty' } });
    }
  });

  it.each<[string, ColumnType, CellValue]>([
    ['hello <script>', 'text', { type: 'text', value: 'hello <script>' }],
    [' padded ', 'text', { type: 'text', value: ' padded ' }],
    ['12,5', 'number', { type: 'number', value: '12.5' }],
    ['-3', 'number', { type: 'number', value: '-3' }],
    ['TRUE', 'boolean', { type: 'boolean', value: true }],
    ['false', 'boolean', { type: 'boolean', value: false }],
    ['истина', 'boolean', { type: 'boolean', value: true }],
    ['FALSO', 'boolean', { type: 'boolean', value: false }],
    ['2026-12-23', 'datetime', { type: 'datetime', value: '2026-12-23T00:00:00Z' }],
    ['2026-12-23T10:30:00Z', 'datetime', { type: 'datetime', value: '2026-12-23T10:30:00Z' }],
    ['12.50 USD', 'currency', { type: 'currency', amount: '12.50', currency: 'USD' }],
    ['eur 3,5', 'currency', { type: 'currency', amount: '3.5', currency: 'EUR' }],
    ['-1USD', 'currency', { type: 'currency', amount: '-1', currency: 'USD' }],
    ['{"a": [1, null]}', 'json', { type: 'json', value: { a: [1, null] } }],
    ['"text"', 'json', { type: 'json', value: 'text' }],
  ])('%j as %s', (text, type, expected) => {
    expect(parse(text, type)).toEqual({ ok: true, value: expected });
    expect(CellValue.safeParse(value(text, type)).success).toBe(true);
  });

  it.each<[string, ColumnType, string]>([
    ['12abc', 'number', 'grid.edit.invalid.number'],
    ['1e9', 'number', 'grid.edit.invalid.number'],
    ['yes', 'boolean', 'grid.edit.invalid.boolean'],
    ['2026-13-01', 'datetime', 'grid.edit.invalid.datetime'],
    ['2026-12-23T10:00:00+02:00', 'datetime', 'grid.edit.invalid.datetime'],
    ['tomorrow', 'datetime', 'grid.edit.invalid.datetime'],
    ['12.50', 'currency', 'grid.edit.invalid.currency'],
    ['USD', 'currency', 'grid.edit.invalid.currency'],
    ['12 dollars', 'currency', 'grid.edit.invalid.currency'],
    ['{a: 1}', 'json', 'grid.edit.invalid.json'],
    // JSON.parse reads this as Infinity, which the contracts' JSON type refuses.
    ['1e400', 'json', 'grid.edit.invalid.json'],
    ['[1, -1e999]', 'json', 'grid.edit.invalid.json'],
    ['[1, 2]', 'array', 'grid.edit.invalid.array'],
  ])('refuses %j as %s', (text, type, error) => {
    expect(parse(text, type)).toEqual({ ok: false, error });
  });

  it('reads back what editText writes, for every type', () => {
    const samples: CellValue[] = [
      { type: 'number', value: '-12.50' },
      { type: 'text', value: 'x' },
      { type: 'boolean', value: true },
      { type: 'datetime', value: '2026-12-23T10:00:00Z' },
      { type: 'currency', amount: '12.6', currency: 'USD' },
      { type: 'json', value: { a: 1 } },
    ];
    for (const sample of samples) {
      const type = sample.type as ColumnType;
      expect(parse(editText(sample, words), type)).toEqual({ ok: true, value: sample });
    }
  });
});

describe('sameValue', () => {
  it('compares plain data deeply, ignoring key order', () => {
    expect(sameValue({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameValue([1], { 0: 1 })).toBe(false);
    expect(sameValue([1, 2], [1])).toBe(false);
    expect(sameValue(null, {})).toBe(false);
    expect(sameValue('1', 1)).toBe(false);
  });
});
