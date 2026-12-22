// Value helpers shared by blocks: equality, ordering and type agreement between two inputs.
import type { CellValue, ValueKind } from '@livetables/contracts';
import { currencyMismatch, typeMismatch, type ErrorSite } from './errors.js';
import { Dec } from './numbers.js';

export const EMPTY: CellValue = Object.freeze({ type: 'empty' });

type Json = Extract<CellValue, { type: 'json' }>['value'];

const jsonEqual = (a: Json, b: Json): boolean => {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => jsonEqual(item, b[index] as Json));
  }
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((key) => {
    const bValue = Object.hasOwn(b, key) ? b[key] : undefined;
    return bValue !== undefined && jsonEqual(a[key] as Json, bValue);
  });
};

/** Splits a UTC date-time into whole seconds (ms since epoch) and its fraction digits. */
const dateTimeParts = (text: string): { readonly seconds: number; readonly fraction: string } => {
  const dot = text.indexOf('.');
  if (dot === -1) return { seconds: Date.parse(text), fraction: '' };
  return {
    seconds: Date.parse(`${text.slice(0, dot)}Z`),
    fraction: text.slice(dot + 1, -1),
  };
};

/** Orders two UTC date-times exactly, fractions of a second included (beyond milliseconds). */
export const compareDateTimes = (a: string, b: string): number => {
  const left = dateTimeParts(a);
  const right = dateTimeParts(b);
  if (left.seconds !== right.seconds) return left.seconds < right.seconds ? -1 : 1;
  const width = Math.max(left.fraction.length, right.fraction.length);
  const leftFraction = left.fraction.padEnd(width, '0');
  const rightFraction = right.fraction.padEnd(width, '0');
  return leftFraction < rightFraction ? -1 : leftFraction > rightFraction ? 1 : 0;
};

/**
 * Whether two values are the same: same type and same value. Numbers and amounts compare by
 * value (1.0 equals 1), currencies also by code, date-times by instant, JSON and arrays deeply
 * (object key order does not matter). Values of different types are never the same.
 */
export const sameValue = (a: CellValue, b: CellValue): boolean => {
  switch (a.type) {
    case 'empty':
      return b.type === 'empty';
    case 'number':
      return b.type === 'number' && new Dec(a.value).eq(b.value);
    case 'currency':
      return b.type === 'currency' && a.currency === b.currency && new Dec(a.amount).eq(b.amount);
    case 'text':
    case 'boolean':
      return b.type === a.type && a.value === b.value;
    case 'datetime':
      return b.type === 'datetime' && compareDateTimes(a.value, b.value) === 0;
    case 'json':
      return b.type === 'json' && jsonEqual(a.value, b.value);
    case 'array':
      return (
        b.type === 'array' &&
        a.items.length === b.items.length &&
        a.items.every((item, index) => sameValue(item, b.items[index] ?? EMPTY))
      );
  }
};

/**
 * Requires `right` to have the type of `left` (no implicit conversion), and the same currency
 * code for currencies. Reports the problem on port `rightPort`.
 */
export const requireSameType = (
  site: ErrorSite,
  left: CellValue,
  right: CellValue,
  rightPort: string,
): void => {
  if (left.type !== right.type) typeMismatch(site, rightPort, [left.type], right.type);
  if (left.type === 'currency' && right.type === 'currency' && left.currency !== right.currency) {
    currencyMismatch(site, rightPort, left.currency, right.currency);
  }
};

/** Types that have an order (for lt, lte, gt, gte, min and max of texts and dates). */
export const ORDERED_KINDS: readonly ValueKind[] = ['number', 'currency', 'text', 'datetime'];

/**
 * Orders two values of the same ordered type (check with `requireSameType` first): numbers and
 * amounts by value, text by UTF-16 code units (never locale-dependent), date-times by instant.
 */
export const compareOrdered = (left: CellValue, right: CellValue): number => {
  if (left.type === 'number' && right.type === 'number')
    return new Dec(left.value).cmp(right.value);
  if (left.type === 'currency' && right.type === 'currency') {
    return new Dec(left.amount).cmp(right.amount);
  }
  if (left.type === 'text' && right.type === 'text') {
    return left.value < right.value ? -1 : left.value > right.value ? 1 : 0;
  }
  if (left.type === 'datetime' && right.type === 'datetime') {
    return compareDateTimes(left.value, right.value);
  }
  throw new Error(`compareOrdered: ${left.type} and ${right.type} have no shared order`);
};
