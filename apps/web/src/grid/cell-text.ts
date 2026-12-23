// Cell values as plain text: what a cell shows, what its editor starts with, what is copied, and
// how typed or pasted text becomes a value of the column's type. Every parsed value is checked
// against the contracts (CellValue) before it leaves the grid.
import { CellValue, UtcDateTime, type ColumnType } from '@livetables/contracts';
import type { MessageKey } from '../i18n/translate.js';

/** Locale words for values that are shown as words. */
export interface CellWords {
  readonly true: string;
  readonly false: string;
  /** The label of a list (array) value with this many items. */
  readonly list: (count: number) => string;
}

/** The text a cell's editor starts with, and that is copied. Lists use their label. */
export const editText = (value: CellValue, words: CellWords): string => {
  switch (value.type) {
    case 'empty':
      return '';
    case 'number':
    case 'text':
    case 'datetime':
      return value.value;
    case 'boolean':
      return value.value ? words.true : words.false;
    case 'currency':
      return `${value.amount} ${value.currency}`;
    case 'json':
      return JSON.stringify(value.value);
    case 'array':
      return words.list(value.items.length);
  }
};

/** What a cell shows: plain text, never markup. */
export const displayText = editText;

/** Whether text is written as a plain decimal number (the engine's form). */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * Text for the clipboard. Text that a spreadsheet would read as a formula (starting with =, +,
 * -, @, a tab or a carriage return) gets a leading apostrophe, so pasting into Excel never runs
 * it (AGENTS.md invariant 15). Plain numbers such as -5 are left as they are.
 */
export const copyText = (value: CellValue, words: CellWords): string => {
  const text = editText(value, words);
  return /^[=+\-@\t\r]/.test(text) && !PLAIN_NUMBER.test(text) ? `'${text}` : text;
};

export type ParseResult =
  | { readonly ok: true; readonly value: CellValue }
  | { readonly ok: false; readonly error: MessageKey };

/** Spaces people use to group digits (normal, no-break and narrow no-break). */
const DIGIT_GROUPING = /[ \u00A0\u202F]/g;
const NUMBER_INPUT = /^([+-]?)(\d+)(?:[.,](\d+))?$/;

/**
 * A decimal string in the contracts' form from what a person typed: "1 234,5" → "1234.5",
 * "+007" → "7". Undefined when it is not a plain number (no exponents, no other text).
 */
export const decimalOf = (text: string): string | undefined => {
  const match = NUMBER_INPUT.exec(text.trim().replace(DIGIT_GROUPING, ''));
  if (match === null) return undefined;
  const [, sign = '', whole = '', fraction] = match;
  const digits = whole.replace(/^0+(?=\d)/, '');
  return `${sign === '-' ? '-' : ''}${digits}${fraction === undefined ? '' : `.${fraction}`}`;
};

/** The words for true and false in every language, lower-cased (parsing accepts any of them). */
export interface BooleanWords {
  readonly true: ReadonlySet<string>;
  readonly false: ReadonlySet<string>;
}

const checked = (candidate: unknown, error: MessageKey): ParseResult => {
  const parsed = CellValue.safeParse(candidate);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error };
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_AFTER = /^(.+?)\s*([A-Za-z]{3})$/;
const CURRENCY_BEFORE = /^([A-Za-z]{3})\s*(.+)$/;

const parseCurrency = (text: string): ParseResult => {
  const match = CURRENCY_AFTER.exec(text) ?? CURRENCY_BEFORE.exec(text);
  const error: MessageKey = 'grid.edit.invalid.currency';
  if (match === null) return { ok: false, error };
  const [, first = '', second = ''] = match;
  const [amountText, code] = /^[A-Za-z]{3}$/.test(first) ? [second, first] : [first, second];
  const amount = decimalOf(amountText);
  if (amount === undefined) return { ok: false, error };
  return checked({ type: 'currency', amount, currency: code.toUpperCase() }, error);
};

/**
 * The value of text typed or pasted into a column of type `type`. Empty text clears the cell.
 * Text that is not a valid value of the type gives the message key that explains what to enter.
 */
export const parseCellInput = (
  text: string,
  type: ColumnType,
  booleans: BooleanWords,
): ParseResult => {
  if (text.trim() === '') return { ok: true, value: { type: 'empty' } };
  switch (type) {
    case 'text':
      return { ok: true, value: { type: 'text', value: text } };
    case 'number': {
      const value = decimalOf(text);
      return value === undefined
        ? { ok: false, error: 'grid.edit.invalid.number' }
        : checked({ type: 'number', value }, 'grid.edit.invalid.number');
    }
    case 'boolean': {
      const word = text.trim().toLowerCase();
      if (booleans.true.has(word)) return { ok: true, value: { type: 'boolean', value: true } };
      if (booleans.false.has(word)) return { ok: true, value: { type: 'boolean', value: false } };
      return { ok: false, error: 'grid.edit.invalid.boolean' };
    }
    case 'datetime': {
      const trimmed = text.trim();
      const iso = DATE_ONLY.test(trimmed) ? `${trimmed}T00:00:00Z` : trimmed;
      return UtcDateTime.safeParse(iso).success
        ? checked({ type: 'datetime', value: iso }, 'grid.edit.invalid.datetime')
        : { ok: false, error: 'grid.edit.invalid.datetime' };
    }
    case 'currency':
      return parseCurrency(text.trim());
    case 'json': {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return { ok: false, error: 'grid.edit.invalid.json' };
      }
      return checked({ type: 'json', value: parsed }, 'grid.edit.invalid.json');
    }
    case 'array':
      return { ok: false, error: 'grid.edit.invalid.array' };
  }
};

/** Deep equality of plain data (key order ignored), to skip edits that change nothing. */
export const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  const recordA = a as Record<string, unknown>;
  const recordB = b as Record<string, unknown>;
  return keysA.every((key) => Object.hasOwn(recordB, key) && sameValue(recordA[key], recordB[key]));
};
