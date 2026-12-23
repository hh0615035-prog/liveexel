// Numbers, amounts and dates in the user's locale. Display goes through Intl (with the column's
// format); typed and pasted text is read strictly by the locale's own separators and date order,
// with a hint when it could be read another way. Stored values stay canonical: decimal strings
// and UTC ISO date-times. Dates and times are shown and read in UTC, as they are stored.
import { CellValue, UtcDateTime, type ColumnType } from '@livetables/contracts';
import type { MessageKey, MessageParams } from '../i18n/translate.js';
import {
  booleanOf,
  canonicalText,
  guardFormula,
  jsonOf,
  type BooleanWords,
  type CellWords,
} from './cell-text.js';

// ---- column formats --------------------------------------------------------------------------

/** Display format of a number or currency column. */
export interface NumberFormatSpec {
  /** Digit grouping by the locale's rules (1,234 or 1 234). */
  readonly grouping: boolean;
  /** Fixed decimal places; undefined: as many as the value has. */
  readonly decimals?: number;
}

/** Most fixed decimal places a format may ask for. */
export const MAX_FORMAT_DECIMALS = 10;

/** "#,##0" or "0", then ".00…" (fixed places) or ".#" (as many as the value has). */
const NUMBER_FORMAT = /^(#,##0|0)(?:\.(0{1,10}|#))?$/;
const DEFAULT_NUMBER_FORMAT: NumberFormatSpec = { grouping: true };

/** The number format a column's format string asks for; unknown strings mean the default. */
export const numberFormatOf = (format: string | undefined): NumberFormatSpec => {
  const match = format === undefined ? null : NUMBER_FORMAT.exec(format);
  if (match === null) return DEFAULT_NUMBER_FORMAT;
  const [, whole, fraction] = match;
  const grouping = whole === '#,##0';
  if (fraction === '#') return { grouping };
  return { grouping, decimals: fraction?.length ?? 0 };
};

/** The format string for a number format; null for the default (grouped, as many places). */
export const numberFormatPattern = (spec: NumberFormatSpec): string | null => {
  if (spec.grouping && spec.decimals === undefined) return null;
  const whole = spec.grouping ? '#,##0' : '0';
  if (spec.decimals === undefined) return `${whole}.#`;
  return spec.decimals === 0 ? whole : `${whole}.${'0'.repeat(spec.decimals)}`;
};

export const DATE_FORMATS = ['date', 'datetime'] as const;
/** Display format of a date-time column: the date only, or the date and time. */
export type DateFormatSpec = (typeof DATE_FORMATS)[number];

/** The date format a column's format string asks for; undefined: the date, and the time unless it is midnight. */
export const dateFormatOf = (format: string | undefined): DateFormatSpec | undefined =>
  DATE_FORMATS.find((option) => option === format);

// ---- locale rules ----------------------------------------------------------------------------

type DatePart = 'day' | 'month' | 'year';

/** What a locale writes numbers and dates with, read from Intl. */
export interface LocaleRules {
  readonly locale: string;
  readonly decimal: string;
  readonly group: string;
  /** Order of the parts of a numeric date, such as month, day, year in English. */
  readonly dateOrder: readonly DatePart[];
  readonly dateSeparator: string;
}

const numberFormats = new Map<string, Intl.NumberFormat>();
const numberFormatter = (locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat => {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = numberFormats.get(key);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat(locale, options);
    numberFormats.set(key, formatter);
  }
  return formatter;
};

const dateFormats = new Map<string, Intl.DateTimeFormat>();
const dateFormatter = (
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat => {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = dateFormats.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
    dateFormats.set(key, formatter);
  }
  return formatter;
};

const NUMERIC_DATE: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
};

const rulesCache = new Map<string, LocaleRules>();

/** The separators and date order of a locale ("en", "ru", "es"), from Intl. */
export const localeRulesOf = (locale: string): LocaleRules => {
  const cached = rulesCache.get(locale);
  if (cached !== undefined) return cached;
  const numberParts = numberFormatter(locale, { useGrouping: 'always' }).formatToParts(12345.6);
  const dateParts = dateFormatter(locale, NUMERIC_DATE).formatToParts(Date.UTC(2026, 11, 23));
  const rules: LocaleRules = {
    locale,
    decimal: numberParts.find((part) => part.type === 'decimal')?.value ?? '.',
    group: numberParts.find((part) => part.type === 'group')?.value ?? ',',
    dateOrder: dateParts
      .map((part) => part.type)
      .filter((type): type is DatePart => type === 'day' || type === 'month' || type === 'year'),
    dateSeparator: dateParts.find((part) => part.type === 'literal')?.value ?? '/',
  };
  rulesCache.set(locale, rules);
  return rules;
};

// ---- numbers ---------------------------------------------------------------------------------

/** A decimal string as Intl's exact decimal input. */
const exact = (decimal: string): `${number}` => decimal as `${number}`;

/** Intl allows at most this many fraction digits. */
const MAX_INTL_FRACTION = 100;
const fractionDigitsOf = (decimal: string): number =>
  Math.min(decimal.split('.')[1]?.length ?? 0, MAX_INTL_FRACTION);

const grouping = (spec: NumberFormatSpec): 'auto' | false => (spec.grouping ? 'auto' : false);

/** A number for display: grouped and with places as the format says, never losing digits otherwise. */
export const formatNumber = (
  rules: LocaleRules,
  decimal: string,
  spec: NumberFormatSpec,
): string => {
  const places = spec.decimals ?? fractionDigitsOf(decimal);
  return numberFormatter(rules.locale, {
    useGrouping: grouping(spec),
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  }).format(exact(decimal));
};

/** An amount for display, with the currency's symbol and at least its usual decimal places. */
export const formatCurrency = (
  rules: LocaleRules,
  amount: string,
  currency: string,
  spec: NumberFormatSpec,
): string => {
  const usual = numberFormatter(rules.locale, {
    style: 'currency',
    currency,
  }).resolvedOptions().maximumFractionDigits;
  const least = spec.decimals ?? usual ?? 2;
  const most = spec.decimals ?? Math.max(least, fractionDigitsOf(amount));
  return numberFormatter(rules.locale, {
    style: 'currency',
    currency,
    useGrouping: grouping(spec),
    minimumFractionDigits: least,
    maximumFractionDigits: most,
  }).format(exact(amount));
};

/** The locale's form of a decimal string without grouping, for editing: "-1234,5". */
const editNumber = (rules: LocaleRules, decimal: string): string =>
  decimal.replace('.', rules.decimal);

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SPACES = ' \u00A0\u202F';

/** How a number could be read differently with the other common separators. */
export type NumberAmbiguity = 'thousands' | 'decimal';

export interface ParsedNumber {
  /** Canonical decimal string. */
  readonly value: string;
  readonly ambiguous?: NumberAmbiguity;
}

/**
 * A decimal string from text in the locale's form: its decimal separator, and optionally its
 * group separator between groups of three digits ("1,234.5" in English, "1 234,5" in Russian).
 * Anything else, such as the other locale's separators or an exponent, gives undefined.
 */
export const parseLocaleNumber = (text: string, rules: LocaleRules): ParsedNumber | undefined => {
  const group = SPACES.includes(rules.group) ? `[${SPACES}]` : escape(rules.group);
  const pattern = new RegExp(
    `^([+\\-\\u2212]?)(\\d{1,3}(?:${group}\\d{3})+|\\d+)(?:${escape(rules.decimal)}(\\d+))?$`,
    'u',
  );
  const trimmed = text.trim();
  const match = pattern.exec(trimmed);
  if (match === null) return undefined;
  const [, sign = '', whole = '', fraction] = match;
  const digits = whole.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  const value = `${sign === '' || sign === '+' ? '' : '-'}${digits}${fraction === undefined ? '' : `.${fraction}`}`;
  // One "." or "," followed by exactly three digits reads as thousands in some locales and as
  // a decimal part in others: "1,234" is 1234 in English and 1.234 in Russian.
  const marks = trimmed.match(/[.,]/g) ?? [];
  const lone = /^[+\-\u2212]?(\d{1,3})[.,]\d{3}$/u.exec(trimmed);
  if (marks.length !== 1 || lone === null || lone[1] === '0') return { value };
  return { value, ambiguous: fraction === undefined ? 'thousands' : 'decimal' };
};

// ---- dates -----------------------------------------------------------------------------------

const pad = (value: number, length = 2): string => String(value).padStart(length, '0');

/** Whether a date-time is exactly midnight UTC. */
const isMidnight = (date: Date): boolean =>
  date.getUTCHours() === 0 &&
  date.getUTCMinutes() === 0 &&
  date.getUTCSeconds() === 0 &&
  date.getUTCMilliseconds() === 0;

/** "10:30", "10:30:15" or "10:30:15.250", 24-hour. */
const editTime = (date: Date): string => {
  const base = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
  const seconds = date.getUTCSeconds();
  const millis = date.getUTCMilliseconds();
  if (seconds === 0 && millis === 0) return base;
  const withSeconds = `${base}:${pad(seconds)}`;
  return millis === 0 ? withSeconds : `${withSeconds}.${pad(millis, 3)}`;
};

/** A date-time for display: the locale's numeric date, then the time with "UTC" unless left out. */
export const formatDateTime = (
  rules: LocaleRules,
  iso: string,
  spec: DateFormatSpec | undefined,
): string => {
  const date = new Date(iso);
  const showTime = spec === 'datetime' || (spec === undefined && !isMidnight(date));
  if (!showTime) return dateFormatter(rules.locale, NUMERIC_DATE).format(date);
  const seconds = date.getUTCSeconds() !== 0 || date.getUTCMilliseconds() !== 0;
  return dateFormatter(rules.locale, {
    ...NUMERIC_DATE,
    hour: 'numeric',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
    timeZoneName: 'short',
  }).format(date);
};

/** A date-time for editing: the locale's numeric date, then a 24-hour time unless midnight. */
const editDateTime = (rules: LocaleRules, iso: string): string => {
  const date = new Date(iso);
  const day = dateFormatter(rules.locale, NUMERIC_DATE).format(date);
  return isMidnight(date) ? day : `${day} ${editTime(date)}`;
};

/** A date written out in words in the locale, which no one can misread. */
export const longDate = (rules: LocaleRules, iso: string): string =>
  dateFormatter(rules.locale, { dateStyle: 'long' }).format(new Date(iso));

export interface ParsedDate {
  /** Canonical UTC ISO date-time. */
  readonly value: string;
  /** The day and month could be swapped (both 12 or less, and different). */
  readonly ambiguous: boolean;
}

/**
 * A UTC date-time from text: an ISO date or date-time, or the locale's numeric date (its part
 * order and separator, a four-digit year), optionally followed by a time (24-hour, or with
 * AM/PM) and "UTC". Undefined for anything else, including dates and times that do not exist
 * (the contracts' UtcDateTime checks the calendar: days per month, leap years, 0–23 hours).
 */
export const parseLocaleDate = (text: string, rules: LocaleRules): ParsedDate | undefined => {
  const trimmed = text.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const value = `${trimmed}T00:00:00Z`;
    return UtcDateTime.safeParse(value).success ? { value, ambiguous: false } : undefined;
  }
  if (UtcDateTime.safeParse(trimmed).success) return { value: trimmed, ambiguous: false };

  const parts = rules.dateOrder
    .map((part) => (part === 'year' ? '(\\d{4})' : '(\\d{1,2})'))
    .join(escape(rules.dateSeparator));
  const time =
    '(?:,?\\s+(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:[.,](\\d{1,3}))?)?(?:\\s*([AaPp])\\.?\\s?[Mm]\\.?)?)?';
  const match = new RegExp(`^${parts}${time}(?:\\s*(?:UTC|GMT|Z))?$`, 'u').exec(trimmed);
  if (match === null) return undefined;
  const field = (part: DatePart): number => Number(match[rules.dateOrder.indexOf(part) + 1]);
  const [year, month, day] = [field('year'), field('month'), field('day')];
  const [hourText, minuteText, secondText = '0', fractionText = '', meridiem] = match.slice(4);
  let hour = Number(hourText ?? '0');
  const minute = Number(minuteText ?? '0');
  const second = Number(secondText);
  if (meridiem !== undefined) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (meridiem.toLowerCase() === 'p' ? 12 : 0);
  }
  const millis = fractionText === '' ? '' : `.${fractionText.padEnd(3, '0')}`;
  const value = `${pad(year, 4)}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}${millis}Z`;
  if (!UtcDateTime.safeParse(value).success) return undefined;
  return { value, ambiguous: day <= 12 && month <= 12 && day !== month };
};

// ---- cells -----------------------------------------------------------------------------------

/** A message key with its parameters. */
export interface Hint {
  readonly key: MessageKey;
  readonly params?: MessageParams;
}

export type CellParse =
  | {
      readonly ok: true;
      readonly value: CellValue;
      /** Set when the text could be read another way: what it was read as. */
      readonly hint?: Hint;
    }
  | { readonly ok: false; readonly error: Hint };

/** A column as far as display is concerned. */
export interface FormatColumn {
  readonly type: ColumnType;
  readonly format?: string;
}

/** How cells are written and read in one locale. */
export interface CellFormat {
  readonly rules: LocaleRules;
  /** What a cell shows, by its column's format. */
  readonly display: (value: CellValue, column: FormatColumn) => string;
  /** What a cell's editor starts with: the locale's form, read back by `parse` unchanged. */
  readonly edit: (value: CellValue) => string;
  /** What is copied: the editing form, with the formula guard. */
  readonly copy: (value: CellValue) => string;
  /**
   * The value of text typed or pasted into a column of `type`; `previous` is the cell's value
   * (an amount without a currency keeps the previous one, and a date-time that names the same
   * moment keeps the stored form). Empty text clears the cell.
   */
  readonly parse: (text: string, type: ColumnType, previous: CellValue) => CellParse;
}

const checked = (candidate: unknown): CellValue | undefined => {
  const parsed = CellValue.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
};

/** The symbol the locale shows for a currency, such as "$" or "US$". */
const currencySymbol = (rules: LocaleRules, currency: string): string =>
  numberFormatter(rules.locale, { style: 'currency', currency })
    .formatToParts(1)
    .find((part) => part.type === 'currency')?.value ?? currency;

const numberHint = (rules: LocaleRules, parsed: ParsedNumber, shown: string): Hint | undefined => {
  if (parsed.ambiguous === undefined) return undefined;
  const separator = parsed.ambiguous === 'thousands' ? rules.group : rules.decimal;
  return { key: `grid.edit.ambiguous.${parsed.ambiguous}`, params: { value: shown, separator } };
};

/** The cell format of a locale, with its words for booleans and lists. */
export const cellFormatFor = (
  locale: string,
  words: CellWords,
  booleans: BooleanWords,
): CellFormat => {
  const rules = localeRulesOf(locale);
  const examples = {
    number: formatNumber(rules, '1234.5', DEFAULT_NUMBER_FORMAT),
    currency: `${formatNumber(rules, '1234.50', DEFAULT_NUMBER_FORMAT)} USD`,
    date: formatDateTime(rules, '2026-12-23T00:00:00Z', 'date'),
    dateTime: editDateTime(rules, '2026-12-23T14:30:00Z'),
  };

  const display = (value: CellValue, column: FormatColumn): string => {
    switch (value.type) {
      case 'number':
        return formatNumber(rules, value.value, numberFormatOf(column.format));
      case 'currency':
        return formatCurrency(rules, value.amount, value.currency, numberFormatOf(column.format));
      case 'datetime':
        return formatDateTime(rules, value.value, dateFormatOf(column.format));
      default:
        return canonicalText(value, words);
    }
  };

  const edit = (value: CellValue): string => {
    switch (value.type) {
      case 'number':
        return editNumber(rules, value.value);
      case 'currency':
        return `${editNumber(rules, value.amount)} ${value.currency}`;
      case 'datetime':
        return editDateTime(rules, value.value);
      default:
        return canonicalText(value, words);
    }
  };

  const parseNumber = (text: string): CellParse => {
    const error: Hint = { key: 'grid.edit.invalid.number', params: { example: examples.number } };
    const parsed = parseLocaleNumber(text, rules);
    const value =
      parsed === undefined ? undefined : checked({ type: 'number', value: parsed.value });
    if (parsed === undefined || value === undefined) return { ok: false, error };
    const hint = numberHint(rules, parsed, editNumber(rules, parsed.value));
    return hint === undefined ? { ok: true, value } : { ok: true, value, hint };
  };

  const parseCurrency = (text: string, previous: CellValue): CellParse => {
    const error: Hint = {
      key: 'grid.edit.invalid.currency',
      params: { example: examples.currency },
    };
    const trimmed = text.trim();
    const after = /^(.*?)\s*([A-Za-z]{3})$/u.exec(trimmed);
    const before = /^([A-Za-z]{3})\s*(.+)$/u.exec(trimmed);
    let amountText = trimmed;
    let code: string | undefined;
    if (after !== null) [, amountText = '', code] = after;
    else if (before !== null) [, code, amountText = ''] = before;
    else if (previous.type === 'currency') {
      // The amount alone, or with the symbol shown for the cell's currency, keeps that currency.
      const symbol = currencySymbol(rules, previous.currency);
      code = previous.currency;
      if (trimmed.startsWith(symbol)) amountText = trimmed.slice(symbol.length);
      else if (trimmed.endsWith(symbol)) amountText = trimmed.slice(0, -symbol.length);
    }
    if (code === undefined) return { ok: false, error };
    const parsed = parseLocaleNumber(amountText, rules);
    const value =
      parsed === undefined
        ? undefined
        : checked({ type: 'currency', amount: parsed.value, currency: code.toUpperCase() });
    if (parsed === undefined || value === undefined) return { ok: false, error };
    const hint = numberHint(rules, parsed, editNumber(rules, parsed.value));
    return hint === undefined ? { ok: true, value } : { ok: true, value, hint };
  };

  const parseDate = (text: string, previous: CellValue): CellParse => {
    const parsed = parseLocaleDate(text, rules);
    if (parsed === undefined) {
      return {
        ok: false,
        error: {
          key: 'grid.edit.invalid.datetime',
          params: { date: examples.date, dateTime: examples.dateTime },
        },
      };
    }
    const same =
      previous.type === 'datetime' && Date.parse(previous.value) === Date.parse(parsed.value);
    const value: CellValue = same ? previous : { type: 'datetime', value: parsed.value };
    if (!parsed.ambiguous) return { ok: true, value };
    return {
      ok: true,
      value,
      hint: { key: 'grid.edit.ambiguous.date', params: { value: longDate(rules, parsed.value) } },
    };
  };

  const parse = (text: string, type: ColumnType, previous: CellValue): CellParse => {
    if (text.trim() === '') return { ok: true, value: { type: 'empty' } };
    switch (type) {
      case 'text':
        return { ok: true, value: { type: 'text', value: text } };
      case 'number':
        return parseNumber(text);
      case 'currency':
        return parseCurrency(text, previous);
      case 'datetime':
        return parseDate(text, previous);
      case 'boolean': {
        const value = booleanOf(text, booleans);
        return value === undefined
          ? {
              ok: false,
              error: {
                key: 'grid.edit.invalid.boolean',
                params: { true: words.true, false: words.false },
              },
            }
          : { ok: true, value: { type: 'boolean', value } };
      }
      case 'json': {
        const value = jsonOf(text);
        return value === undefined
          ? { ok: false, error: { key: 'grid.edit.invalid.json' } }
          : { ok: true, value };
      }
      case 'array':
        return { ok: false, error: { key: 'grid.edit.invalid.array' } };
    }
  };

  return { rules, display, edit, copy: (value) => guardFormula(edit(value)), parse };
};
