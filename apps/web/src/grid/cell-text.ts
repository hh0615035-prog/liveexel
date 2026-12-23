// Cell values as plain text, the parts that do not depend on the user's locale: words for
// booleans and lists, JSON, the clipboard's formula guard, and value equality. Numbers, amounts
// and dates are written and read by the user's locale (locale-format.ts).
import { CellValue } from '@livetables/contracts';

/** Locale words for values that are shown as words. */
export interface CellWords {
  readonly true: string;
  readonly false: string;
  /** The label of a list (array) value with this many items. */
  readonly list: (count: number) => string;
}

/** The words for true and false in every language, lower-cased (parsing accepts any of them). */
export interface BooleanWords {
  readonly true: ReadonlySet<string>;
  readonly false: ReadonlySet<string>;
}

/**
 * Canonical text of a value: what the contracts store, with words for booleans and lists. Used
 * for the values the locale does not change (text, booleans, JSON, lists).
 */
export const canonicalText = (value: CellValue, words: CellWords): string => {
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

/** Whether text is written as a plain decimal number, with either decimal separator. */
const PLAIN_NUMBER = /^-?\d+([.,]\d+)?$/;

/**
 * Text for the clipboard. Text that a spreadsheet would read as a formula (starting with =, +,
 * -, @, a tab or a carriage return) gets a leading apostrophe, so pasting into Excel never runs
 * it (AGENTS.md invariant 15). Plain numbers such as -5 or -5,25 are left as they are.
 */
export const guardFormula = (text: string): string =>
  /^[=+\-@\t\r]/.test(text) && !PLAIN_NUMBER.test(text) ? `'${text}` : text;

/** Whether a word is one of the words for true or false. */
export const booleanOf = (text: string, booleans: BooleanWords): boolean | undefined => {
  const word = text.trim().toLowerCase();
  if (booleans.true.has(word)) return true;
  if (booleans.false.has(word)) return false;
  return undefined;
};

/** A JSON value from text, checked by the contracts (which refuse numbers such as 1e400). */
export const jsonOf = (text: string): CellValue | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const checked = CellValue.safeParse({ type: 'json', value: parsed });
  return checked.success ? checked.data : undefined;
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
