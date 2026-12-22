// Decimal arithmetic for blocks. Numbers are decimal strings in cell values and decimal.js
// values while computing; JavaScript floating point is never used for math.
import {
  maxDecimalExponent,
  type CellValue,
  type CurrencyCode,
  type RoundingMode,
  type ValueKind,
} from '@livetables/contracts';
import { Decimal } from 'decimal.js';
import { invalidValue, typeMismatch, type ErrorSite } from './errors.js';

/** Significant digits kept by every arithmetic result. */
export const DECIMAL_PRECISION = 20;

/**
 * The engine's own Decimal constructor: a configured clone, so the global decimal.js defaults
 * are never touched. Results keep 20 significant digits and round half away from zero
 * (ROUND_HALF_UP in decimal.js terms). Modulo truncates (the result has the dividend's sign, as
 * in most spreadsheets' MOD of positive numbers and JavaScript's %). Past `maxDecimalExponent`
 * a result becomes Infinity (reported as overflow); below its negative it becomes zero.
 */
export const Dec = Decimal.clone({
  precision: DECIMAL_PRECISION,
  rounding: Decimal.ROUND_HALF_UP,
  modulo: Decimal.ROUND_DOWN,
  maxE: maxDecimalExponent,
  minE: -maxDecimalExponent,
  toExpNeg: -9e15,
  toExpPos: 9e15,
  crypto: false,
});

const ROUNDING: Readonly<Record<RoundingMode, Decimal.Rounding>> = {
  halfAwayFromZero: Decimal.ROUND_HALF_UP,
  halfEven: Decimal.ROUND_HALF_EVEN,
};

export const roundingOf = (mode: RoundingMode): Decimal.Rounding => ROUNDING[mode];

export const NUMERIC_KINDS: readonly ValueKind[] = ['number', 'currency'];

/** A number or a currency amount while computing. `currency` is undefined for plain numbers. */
export interface Numeric {
  readonly amount: Decimal;
  readonly currency: CurrencyCode | undefined;
}

/** Parses a decimal string from a cell value; a number beyond the range is an overflow error. */
export const decimalOf = (site: ErrorSite, port: string, text: string, index?: number): Decimal => {
  const value = new Dec(text);
  return value.isFinite() ? value : invalidValue(site, port, 'overflow', index);
};

/** Reads a number or currency value; any other type is a type mismatch on `port`. */
export const numericOf = (
  site: ErrorSite,
  port: string,
  value: CellValue,
  index?: number,
): Numeric => {
  if (value.type === 'number') {
    return { amount: decimalOf(site, port, value.value, index), currency: undefined };
  }
  if (value.type === 'currency') {
    return { amount: decimalOf(site, port, value.amount, index), currency: value.currency };
  }
  return typeMismatch(site, port, NUMERIC_KINDS, value.type, index);
};

/**
 * Canonical decimal string of a finite result: no exponent, no trailing zeros, no "-0".
 * Infinity is an overflow and NaN an undefined result, both reported on output `port`.
 */
export const decimalString = (site: ErrorSite, port: string, value: Decimal): string => {
  if (value.isNaN()) return invalidValue(site, port, 'undefinedResult');
  if (!value.isFinite()) return invalidValue(site, port, 'overflow');
  return value.isZero() ? '0' : value.toFixed();
};

/** Builds the output value: a number, or a currency amount when `currency` is set. */
export const numericValue = (
  site: ErrorSite,
  port: string,
  amount: Decimal,
  currency: CurrencyCode | undefined,
): CellValue => {
  const text = decimalString(site, port, amount);
  return currency === undefined
    ? { type: 'number', value: text }
    : { type: 'currency', amount: text, currency };
};

/** `[+-]digits[.digits][e±digits]`, or `.5`; no thousands separators, no locale formats. */
const NUMBER_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Parses number text (surrounding whitespace allowed); undefined when it is not a number. */
export const parseNumberText = (text: string): Decimal | undefined => {
  const trimmed = text.trim();
  return NUMBER_TEXT.test(trimmed) ? new Dec(trimmed) : undefined;
};
