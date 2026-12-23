// Cell values as files hold them: read from CSV text with a chosen decimal separator, from the
// numbers XLSX stores, and written back as text. Only values cross: never a formula or a schema
// (AGENTS.md invariant 15).
import {
  DecimalString,
  UtcDateTime,
  maxDecimalExponent,
  type CellValue,
  type ColumnType,
} from '@livetables/contracts';
import { booleanOf, jsonOf, type BooleanWords } from '../grid/cell-text.js';

export const DECIMAL_SEPARATORS = ['dot', 'comma'] as const;
export type DecimalSeparator = (typeof DECIMAL_SEPARATORS)[number];

export const DECIMAL_CHARS: Readonly<Record<DecimalSeparator, string>> = { dot: '.', comma: ',' };

const EMPTY: CellValue = { type: 'empty' };

// ---- numbers -----------------------------------------------------------------------------------

/**
 * A number with the chosen decimal separator. The digits may be grouped by threes with the other
 * separator or a space (1,234.5 or 1.234,5 or 1 234,5), the same character throughout.
 */
const NUMBER_PATTERNS: Readonly<Record<DecimalSeparator, RegExp>> = {
  dot: /^([+-]?)(\d{1,3}(?:([, \u00A0\u202F])\d{3})(?:\3\d{3})*|\d+)(?:\.(\d+))?$/u,
  comma: /^([+-]?)(\d{1,3}(?:([. \u00A0\u202F])\d{3})(?:\3\d{3})*|\d+)(?:,(\d+))?$/u,
};

/** A decimal string without its sign when it is zero ("-0.0" is "0.0"). */
const unsignedZero = (decimal: string): string =>
  /^-[0.]+$/.test(decimal) ? decimal.slice(1) : decimal;

/**
 * The decimal string of a number written in a file, or undefined when the text is not one. A
 * whole part with a leading zero (007) is an identifier, not a number, and so is a number too
 * large for the engine (maxDecimalExponent).
 */
export const decimalOf = (text: string, separator: DecimalSeparator): string | undefined => {
  const match = NUMBER_PATTERNS[separator].exec(text.trim());
  if (match === null) return undefined;
  const [, sign = '', grouped = '', group = '', fraction] = match;
  const whole = group === '' ? grouped : grouped.replaceAll(group, '');
  if (whole.length > maxDecimalExponent + 1) return undefined;
  // DecimalString refuses a whole part with a leading zero, so 007 stays text.
  const decimal = unsignedZero(
    `${sign === '-' ? '-' : ''}${whole}${fraction === undefined ? '' : `.${fraction}`}`,
  );
  return DecimalString.safeParse(decimal).success ? decimal : undefined;
};

/** A decimal string with the chosen separator (for writing). */
export const withSeparator = (decimal: string, separator: DecimalSeparator): string =>
  separator === 'dot' ? decimal : decimal.replace('.', DECIMAL_CHARS[separator]);

/** A decimal string without trailing zeros after the point ("12.50" is "12.5", "3.0" is "3"). */
const trimmed = (decimal: string): string =>
  decimal.includes('.') ? decimal.replace(/\.?0+$/, '') : decimal;

const SCIENTIFIC = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

/** Rounds a string of digits to `places` digits, half up; the carry may add a digit in front. */
const roundDigits = (digits: string, places: number): { digits: string; carried: boolean } => {
  const kept = digits.slice(0, places);
  if (digits.charAt(places) < '5') return { digits: kept, carried: false };
  const out = kept.split('');
  for (let index = out.length - 1; index >= 0; index -= 1) {
    if (out[index] !== '9') {
      out[index] = String(Number(out[index]) + 1);
      return { digits: out.join(''), carried: false };
    }
    out[index] = '0';
  }
  return { digits: `1${out.join('')}`, carried: true };
};

/**
 * The decimal string of a number as a spreadsheet stores it ("1.5", "1E-3", "1.2345E+21"),
 * rounded to `significant` digits: Excel keeps 15, so 0.30000000000000004 reads as 0.3.
 * Undefined when it is not a number or too large for the engine.
 */
export const decimalOfStoredNumber = (text: string, significant = 15): string | undefined => {
  const match = SCIENTIFIC.exec(text.trim());
  if (match === null) return undefined;
  const [, sign = '', whole = '', fraction = '', exponent = '0'] = match;
  let digits = `${whole}${fraction}`;
  let point = whole.length + Number(exponent);
  const leading = /^0*/.exec(digits)?.[0].length ?? 0;
  digits = digits.slice(leading);
  point -= leading;
  if (digits === '' || /^0+$/.test(digits)) return '0';
  if (digits.length > significant) {
    const rounded = roundDigits(digits, significant);
    digits = rounded.digits;
    if (rounded.carried) point += 1;
  }
  digits = digits.replace(/0+$/, '');
  if (point > maxDecimalExponent + 1) return undefined;
  if (point < -maxDecimalExponent) return '0';
  const body =
    point <= 0
      ? `0.${'0'.repeat(-point)}${digits}`
      : point >= digits.length
        ? `${digits}${'0'.repeat(point - digits.length)}`
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return `${sign === '-' ? '-' : ''}${body}`;
};

/**
 * The decimal as a JavaScript number when that number is exactly the decimal (trailing zeros
 * aside); undefined when a number would change it (more than about 15 digits).
 */
export const exactNumberOf = (decimal: string): number | undefined => {
  const number = Number(decimal);
  if (!Number.isFinite(number)) return undefined;
  return decimalOfStoredNumber(String(number), Number.POSITIVE_INFINITY) ===
    unsignedZero(trimmed(decimal))
    ? number
    : undefined;
};

// ---- dates -------------------------------------------------------------------------------------

const DATE_ONLY = /^(\d{4}-\d{2}-\d{2})$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?Z?$/;

/** A UTC date-time from ISO text: a date (midnight UTC) or a date and time, read as UTC. */
export const dateTimeOf = (text: string): string | undefined => {
  const value = text.trim();
  const date = DATE_ONLY.exec(value);
  const dateTime = DATE_TIME.exec(value);
  const iso =
    date !== null
      ? `${date[1] ?? ''}T00:00:00Z`
      : dateTime !== null
        ? `${dateTime[1] ?? ''}T${dateTime[2] ?? ''}${dateTime[3] ?? ':00'}Z`
        : undefined;
  // The contracts check the calendar too (no 31 February, 29 February only in leap years).
  return iso !== undefined && UtcDateTime.safeParse(iso).success ? iso : undefined;
};

/** A UTC date-time from a Date; whole seconds are written without milliseconds. */
export const dateTimeOfDate = (date: Date): string | undefined =>
  Number.isNaN(date.getTime()) ? undefined : date.toISOString().replace('.000Z', 'Z');

// ---- reading text ------------------------------------------------------------------------------

/** The column types an import infers, in the order it tries them; text takes the rest. */
export const INFERRED_TYPES = ['number', 'currency', 'datetime', 'boolean', 'json'] as const;
type InferredType = (typeof INFERRED_TYPES)[number];

const isInferred = (type: ColumnType): type is InferredType =>
  (INFERRED_TYPES as readonly string[]).includes(type);

export type TextReader = (text: string) => CellValue | undefined;

const CURRENCY = /^(.+?)\s+([A-Z]{3})$/;

/** How text becomes a value of each inferred type, with the file's decimal separator. */
export const textReaders = (
  separator: DecimalSeparator,
  booleans: BooleanWords,
): Readonly<Record<InferredType, TextReader>> => ({
  number: (text) => {
    const value = decimalOf(text, separator);
    return value === undefined ? undefined : { type: 'number', value };
  },
  currency: (text) => {
    const match = CURRENCY.exec(text.trim());
    const amount = match === null ? undefined : decimalOf(match[1] ?? '', separator);
    return amount === undefined || match === null
      ? undefined
      : { type: 'currency', amount, currency: match[2] ?? '' };
  },
  datetime: (text) => {
    const value = dateTimeOf(text);
    return value === undefined ? undefined : { type: 'datetime', value };
  },
  boolean: (text) => {
    const value = booleanOf(text, booleans);
    return value === undefined ? undefined : { type: 'boolean', value };
  },
  json: (text) => (/^\s*[[{]/.test(text) ? jsonOf(text) : undefined),
});

/** Whether a field holds nothing (spaces only count as nothing). */
export const isBlank = (text: string): boolean => text.trim() === '';

/** The type every non-blank field of a column can be read as; text when there is none. */
export const inferTextType = (
  fields: readonly string[],
  readers: Readonly<Record<InferredType, TextReader>>,
): ColumnType => {
  const filled = fields.filter((field) => !isBlank(field));
  if (filled.length === 0) return 'text';
  return (
    INFERRED_TYPES.find((type) => filled.every((field) => readers[type](field) !== undefined)) ??
    'text'
  );
};

/** A field read as its column's type; blank fields are empty, and text is kept as written. */
export const readText = (
  field: string,
  type: ColumnType,
  readers: Readonly<Record<InferredType, TextReader>>,
): CellValue => {
  if (isBlank(field)) return EMPTY;
  const read = isInferred(type) ? readers[type](field) : undefined;
  return read ?? { type: 'text', value: field };
};

// ---- writing text ------------------------------------------------------------------------------

type Plain = null | boolean | number | string | Plain[] | { readonly [key: string]: Plain };

/** A value as plain JSON data (for lists, which CSV writes as JSON). */
const plainOf = (value: CellValue): Plain => {
  switch (value.type) {
    case 'empty':
      return null;
    case 'number':
      return exactNumberOf(value.value) ?? value.value;
    case 'text':
    case 'datetime':
      return value.value;
    case 'boolean':
      return value.value;
    case 'currency':
      return `${value.amount} ${value.currency}`;
    case 'json':
      return value.value;
    case 'array':
      return value.items.map(plainOf);
  }
};

/**
 * A value as a file writes it in text: numbers and amounts with the chosen decimal separator,
 * TRUE and FALSE, ISO dates, JSON for JSON values and lists. The reverse of reading.
 */
export const textOf = (value: CellValue, separator: DecimalSeparator): string => {
  switch (value.type) {
    case 'empty':
      return '';
    case 'number':
      return withSeparator(value.value, separator);
    case 'text':
    case 'datetime':
      return value.value;
    case 'boolean':
      return value.value ? 'TRUE' : 'FALSE';
    case 'currency':
      return `${withSeparator(value.amount, separator)} ${value.currency}`;
    case 'json':
      return JSON.stringify(value.value);
    case 'array':
      return JSON.stringify(value.items.map(plainOf));
  }
};
