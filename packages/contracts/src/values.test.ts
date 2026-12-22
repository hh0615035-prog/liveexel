import { describe, expect, expectTypeOf, it } from 'vitest';
import { CellValue } from './values.js';

describe('CellValue', () => {
  it.each([
    ['empty', { type: 'empty' }],
    ['number zero', { type: 'number', value: '0' }],
    ['negative decimal', { type: 'number', value: '-12.50' }],
    ['large integer', { type: 'number', value: '123456789012345678901234567890' }],
    ['text', { type: 'text', value: 'hello' }],
    ['empty text', { type: 'text', value: '' }],
    ['boolean', { type: 'boolean', value: false }],
    ['datetime', { type: 'datetime', value: '2026-12-22T10:00:00Z' }],
    ['datetime with ms', { type: 'datetime', value: '2026-12-22T10:00:00.123Z' }],
    ['currency', { type: 'currency', amount: '19.99', currency: 'USD' }],
    ['json object', { type: 'json', value: { a: [1, 'x', null, { b: true }] } }],
    ['json null', { type: 'json', value: null }],
    ['empty array', { type: 'array', items: [] }],
    [
      'nested array',
      {
        type: 'array',
        items: [
          { type: 'number', value: '1' },
          { type: 'array', items: [{ type: 'empty' }, { type: 'text', value: 'x' }] },
        ],
      },
    ],
  ])('accepts %s', (_case, value) => {
    expect(CellValue.safeParse(value).success).toBe(true);
  });

  it.each([
    ['number as JS number', { type: 'number', value: 1 }],
    ['number with exponent', { type: 'number', value: '1e5' }],
    ['number with leading zero', { type: 'number', value: '007' }],
    ['number with plus sign', { type: 'number', value: '+1' }],
    ['number without integer part', { type: 'number', value: '.5' }],
    ['number empty string', { type: 'number', value: '' }],
    ['datetime with offset', { type: 'datetime', value: '2026-12-22T10:00:00+04:00' }],
    ['datetime without zone', { type: 'datetime', value: '2026-12-22T10:00:00' }],
    ['date only', { type: 'datetime', value: '2026-12-22' }],
    ['currency lowercase code', { type: 'currency', amount: '1.00', currency: 'usd' }],
    ['currency numeric amount', { type: 'currency', amount: 1, currency: 'USD' }],
    ['boolean as string', { type: 'boolean', value: 'true' }],
    ['unknown type', { type: 'date', value: '2026-12-22' }],
    ['empty with extra field', { type: 'empty', value: '' }],
    ['array with invalid item', { type: 'array', items: [{ type: 'number', value: 'x' }] }],
    ['bare string', 'hello'],
    ['null', null],
  ])('rejects %s', (_case, value) => {
    expect(CellValue.safeParse(value).success).toBe(false);
  });

  it('keeps Empty distinct from 0 and from empty text', () => {
    const empty = CellValue.parse({ type: 'empty' });
    const zero = CellValue.parse({ type: 'number', value: '0' });
    const emptyText = CellValue.parse({ type: 'text', value: '' });
    expect(empty).not.toEqual(zero);
    expect(empty).not.toEqual(emptyText);
    expect(zero).not.toEqual(emptyText);
  });

  it('infers a precise recursive type (not any)', () => {
    type ArrayCase = Extract<CellValue, { type: 'array' }>;
    expectTypeOf<ArrayCase['items'][number]>().toEqualTypeOf<CellValue>();
    expectTypeOf<CellValue>().not.toBeAny();
  });
});
