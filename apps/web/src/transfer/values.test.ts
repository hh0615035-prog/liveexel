import { maxDecimalExponent, type CellValue } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { BOOLEAN_WORDS } from '../grid/words.js';
import {
  dateTimeOf,
  dateTimeOfDate,
  decimalOf,
  decimalOfStoredNumber,
  exactNumberOf,
  inferTextType,
  isBlank,
  readText,
  textOf,
  textReaders,
  withSeparator,
} from './values.js';

describe('decimalOf', () => {
  it.each([
    ['12', '12'],
    ['-12.50', '-12.50'],
    ['+3.5', '3.5'],
    ['0', '0'],
    ['0.25', '0.25'],
    ['-0', '0'],
    ['-0.00', '0.00'],
    [' 7 ', '7'],
    ['1,234', '1234'],
    ['1,234,567.89', '1234567.89'],
    ['1 234.5', '1234.5'],
    ['1\u00A0234', '1234'],
  ])('reads %j with a dot as %j', (text, decimal) => {
    expect(decimalOf(text, 'dot')).toBe(decimal);
  });

  it.each([
    ['12,5', '12.5'],
    ['-1.234,5', '-1234.5'],
    ['1 234 567,8', '1234567.8'],
    ['1\u202F234,5', '1234.5'],
  ])('reads %j with a comma as %j', (text, decimal) => {
    expect(decimalOf(text, 'comma')).toBe(decimal);
  });

  it.each([
    ['007', 'dot'],
    ['00.5', 'dot'],
    ['0,123', 'dot'],
    ['1,5', 'dot'],
    ['1.5', 'comma'],
    ['1,23', 'dot'],
    ['1,234 567', 'dot'],
    ['12a', 'dot'],
    ['1e5', 'dot'],
    ['', 'dot'],
    ['-', 'dot'],
    ['.5', 'dot'],
    ['5.', 'dot'],
  ] as const)('does not read %j (%s) as a number', (text, separator) => {
    expect(decimalOf(text, separator)).toBeUndefined();
  });

  it('refuses numbers too large for the engine', () => {
    expect(decimalOf('9'.repeat(maxDecimalExponent + 1), 'dot')).toBe(
      '9'.repeat(maxDecimalExponent + 1),
    );
    expect(decimalOf('9'.repeat(maxDecimalExponent + 2), 'dot')).toBeUndefined();
  });

  it('is written back with the chosen separator', () => {
    expect(withSeparator('-12.5', 'comma')).toBe('-12,5');
    expect(withSeparator('-12.5', 'dot')).toBe('-12.5');
    expect(withSeparator('3', 'comma')).toBe('3');
  });
});

describe('decimalOfStoredNumber', () => {
  it.each([
    ['1.5', '1.5'],
    ['-3', '-3'],
    ['0', '0'],
    ['-0', '0'],
    ['0.000', '0'],
    ['12.50', '12.5'],
    ['1E-3', '0.001'],
    ['1.5e3', '1500'],
    ['1.2345E+21', '1234500000000000000000'],
    ['2.5E-7', '0.00000025'],
    ['0.30000000000000004', '0.3'],
    ['123456789012345678', '123456789012346000'],
    ['0.999999999999999999', '1'],
    ['-9.9999999999999999E2', '-1000'],
    ['0012.5', '12.5'],
  ])('reads %j as %j', (text, decimal) => {
    expect(decimalOfStoredNumber(text)).toBe(decimal);
  });

  it('keeps every digit when asked to', () => {
    expect(decimalOfStoredNumber('0.30000000000000004', Number.POSITIVE_INFINITY)).toBe(
      '0.30000000000000004',
    );
  });

  it('rounds half up at the last kept digit', () => {
    expect(decimalOfStoredNumber('1.24', 2)).toBe('1.2');
    expect(decimalOfStoredNumber('1.25', 2)).toBe('1.3');
    expect(decimalOfStoredNumber('1.96', 2)).toBe('2');
  });

  it('refuses text that is not a number and numbers too large for the engine', () => {
    expect(decimalOfStoredNumber('abc')).toBeUndefined();
    // At most maxDecimalExponent + 1 whole digits, as decimalOf allows.
    expect(decimalOfStoredNumber('1E+1000')).toBe(`1${'0'.repeat(maxDecimalExponent)}`);
    expect(decimalOfStoredNumber('1E+1001')).toBeUndefined();
    expect(decimalOfStoredNumber('9.99999999999999999E+1000')).toBeUndefined();
    expect(decimalOfStoredNumber('1E-2000')).toBe('0');
  });
});

describe('exactNumberOf', () => {
  it('gives the number when it is exactly the decimal', () => {
    expect(exactNumberOf('12.50')).toBe(12.5);
    expect(exactNumberOf('-3')).toBe(-3);
    expect(exactNumberOf('0.1')).toBe(0.1);
    expect(exactNumberOf('-0.0')).toBe(-0);
    expect(exactNumberOf('123456789012345')).toBe(123456789012345);
  });

  it('gives nothing when a number would change the decimal', () => {
    expect(exactNumberOf('12345678901234567890')).toBeUndefined();
    expect(exactNumberOf('0.12345678901234567890')).toBeUndefined();
    expect(exactNumberOf(`1${'0'.repeat(400)}`)).toBeUndefined();
  });
});

describe('dates', () => {
  it.each([
    ['2026-12-22', '2026-12-22T00:00:00Z'],
    ['2026-12-22T10:30', '2026-12-22T10:30:00Z'],
    ['2026-12-22 10:30:15', '2026-12-22T10:30:15Z'],
    ['2026-12-22T10:30:15Z', '2026-12-22T10:30:15Z'],
    ['2026-12-22T10:30:15.250Z', '2026-12-22T10:30:15.250Z'],
    [' 2026-01-02 ', '2026-01-02T00:00:00Z'],
    ['2028-02-29', '2028-02-29T00:00:00Z'],
  ])('reads %j as %j', (text, iso) => {
    expect(dateTimeOf(text)).toBe(iso);
  });

  it.each([
    '2026-02-29',
    '2026-04-31',
    '2026-13-01',
    '2026-12-32',
    '22.12.2026',
    '12/22/2026',
    '2026-12-22T25:00',
    'x',
  ])('does not read %j', (text) => {
    expect(dateTimeOf(text)).toBeUndefined();
  });

  it('writes a Date in UTC without zero milliseconds', () => {
    expect(dateTimeOfDate(new Date(Date.UTC(2026, 11, 22, 10, 30)))).toBe('2026-12-22T10:30:00Z');
    expect(dateTimeOfDate(new Date(Date.UTC(2026, 11, 22, 10, 30, 0, 5)))).toBe(
      '2026-12-22T10:30:00.005Z',
    );
    expect(dateTimeOfDate(new Date(Number.NaN))).toBeUndefined();
  });
});

describe('reading text', () => {
  const dot = textReaders('dot', BOOLEAN_WORDS);
  const comma = textReaders('comma', BOOLEAN_WORDS);

  it('reads each inferred type', () => {
    expect(dot.number('1.5')).toEqual({ type: 'number', value: '1.5' });
    expect(dot.currency('12.50 USD')).toEqual({
      type: 'currency',
      amount: '12.50',
      currency: 'USD',
    });
    expect(comma.currency('-1.234,5 EUR')).toEqual({
      type: 'currency',
      amount: '-1234.5',
      currency: 'EUR',
    });
    expect(dot.currency('12.50 usd')).toBeUndefined();
    expect(dot.currency('abc USD')).toBeUndefined();
    expect(dot.datetime('2026-12-22')).toEqual({
      type: 'datetime',
      value: '2026-12-22T00:00:00Z',
    });
    expect(dot.boolean('TRUE')).toEqual({ type: 'boolean', value: true });
    expect(dot.boolean('Ложь')).toEqual({ type: 'boolean', value: false });
    expect(dot.boolean('verdadero')).toEqual({ type: 'boolean', value: true });
    expect(dot.boolean('maybe')).toBeUndefined();
    expect(dot.json('{"a":1}')).toEqual({ type: 'json', value: { a: 1 } });
    expect(dot.json(' [1,2]')).toEqual({ type: 'json', value: [1, 2] });
    expect(dot.json('"text"')).toBeUndefined();
    expect(dot.json('{broken')).toBeUndefined();
  });

  it('infers the first type every filled field reads as, else text', () => {
    expect(inferTextType(['1', ' ', '-2.5', ''], dot)).toBe('number');
    expect(inferTextType(['1,5', '2'], comma)).toBe('number');
    expect(inferTextType(['1,5', '2'], dot)).toBe('text');
    expect(inferTextType(['1 USD', '2.5 EUR'], dot)).toBe('currency');
    expect(inferTextType(['2026-01-01', '2026-01-02 10:00'], dot)).toBe('datetime');
    expect(inferTextType(['true', 'FALSE'], dot)).toBe('boolean');
    expect(inferTextType(['{"a":1}', '[]'], dot)).toBe('json');
    expect(inferTextType(['1', 'x'], dot)).toBe('text');
    expect(inferTextType(['007', '12'], dot)).toBe('text');
    expect(inferTextType([], dot)).toBe('text');
    expect(inferTextType(['', '  '], dot)).toBe('text');
  });

  it('reads a field as its column type; blank is empty and text stays as written', () => {
    expect(readText(' 1,234.5 ', 'number', dot)).toEqual({ type: 'number', value: '1234.5' });
    expect(readText('  ', 'number', dot)).toEqual({ type: 'empty' });
    expect(readText(' padded ', 'text', dot)).toEqual({ type: 'text', value: ' padded ' });
    expect(readText('12', 'array', dot)).toEqual({ type: 'text', value: '12' });
    expect(readText('x', 'number', dot)).toEqual({ type: 'text', value: 'x' });
  });

  it('treats spaces only as blank', () => {
    expect(isBlank(' \t')).toBe(true);
    expect(isBlank(' x')).toBe(false);
  });
});

describe('textOf', () => {
  const cases: [CellValue, string, string][] = [
    [{ type: 'empty' }, '', ''],
    [{ type: 'number', value: '-12.50' }, '-12.50', '-12,50'],
    [{ type: 'text', value: '=1' }, '=1', '=1'],
    [{ type: 'boolean', value: true }, 'TRUE', 'TRUE'],
    [{ type: 'boolean', value: false }, 'FALSE', 'FALSE'],
    [
      { type: 'datetime', value: '2026-12-22T10:00:00Z' },
      '2026-12-22T10:00:00Z',
      '2026-12-22T10:00:00Z',
    ],
    [{ type: 'currency', amount: '3.50', currency: 'EUR' }, '3.50 EUR', '3,50 EUR'],
    [{ type: 'json', value: { a: [1, 'x'] } }, '{"a":[1,"x"]}', '{"a":[1,"x"]}'],
    [
      {
        type: 'array',
        items: [
          { type: 'number', value: '1.5' },
          { type: 'number', value: '12345678901234567890' },
          { type: 'text', value: 'a' },
          { type: 'empty' },
          { type: 'boolean', value: true },
          { type: 'datetime', value: '2026-12-22T10:00:00Z' },
          { type: 'currency', amount: '2', currency: 'USD' },
          { type: 'json', value: null },
          { type: 'array', items: [{ type: 'number', value: '2' }] },
        ],
      },
      '[1.5,"12345678901234567890","a",null,true,"2026-12-22T10:00:00Z","2 USD",null,[2]]',
      '[1.5,"12345678901234567890","a",null,true,"2026-12-22T10:00:00Z","2 USD",null,[2]]',
    ],
  ];

  it.each(cases)('writes %j as %j (dot) and %j (comma)', (value, dot, comma) => {
    expect(textOf(value, 'dot')).toBe(dot);
    expect(textOf(value, 'comma')).toBe(comma);
  });

  it('is read back as the same value', () => {
    for (const separator of ['dot', 'comma'] as const) {
      const readers = textReaders(separator, BOOLEAN_WORDS);
      for (const [value] of cases.slice(1, 8)) {
        const text = textOf(value, separator);
        const type = inferTextType([text], readers);
        expect(readText(text, type, readers)).toEqual(value);
      }
    }
  });
});
