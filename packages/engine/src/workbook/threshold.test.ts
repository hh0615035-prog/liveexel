import type { CellValue } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { isSignificantChange } from './threshold.js';

const num = (value: string): CellValue => ({ type: 'number', value });
const usd = (amount: string): CellValue => ({ type: 'currency', amount, currency: 'USD' });
const eur = (amount: string): CellValue => ({ type: 'currency', amount, currency: 'EUR' });
const text = (value: string): CellValue => ({ type: 'text', value });

describe('isSignificantChange', () => {
  it.each<[string, CellValue, CellValue, number, boolean]>([
    ['no change', num('100'), num('100'), 0.1, false],
    ['the same number written differently', num('100'), num('100.00'), 0.1, false],
    ['a change below the threshold', num('100'), num('100.09'), 0.1, false],
    ['a change exactly at the threshold', num('100'), num('100.1'), 0.1, true],
    ['a change above the threshold', num('100'), num('99.8'), 0.1, true],
    ['a negative previous value', num('-200'), num('-200.1'), 0.1, false],
    ['a large threshold', num('50'), num('54'), 10, false],
    ['a large threshold crossed', num('50'), num('45'), 10, true],
    ['any change with threshold 0', num('100'), num('100.0000001'), 0, true],
    ['a change away from zero', num('0'), num('0.0001'), 0.1, true],
    ['a change to zero', num('5'), num('0'), 0.1, true],
    ['beyond float precision', num('12345678901234567.1'), num('12345678901234567.2'), 0, true],
    ['currency below the threshold', usd('1000'), usd('1000.5'), 0.1, false],
    ['currency above the threshold', usd('1000'), usd('1002'), 0.1, true],
    ['another currency', usd('1000'), eur('1000'), 0.1, true],
    ['a number turned into a currency', num('1000'), usd('1000'), 0.1, true],
    ['text that changed', text('a'), text('b'), 50, true],
    ['text that did not change', text('a'), text('a'), 0, false],
    ['empty to a number', { type: 'empty' }, num('1'), 0.1, true],
  ])('%s', (_name, previous, next, threshold, expected) => {
    expect(isSignificantChange(previous, next, threshold)).toBe(expected);
  });
});
