// Convert blocks: the only place where a value changes type, and only when a node asks for it.
//   to number   (toNumber):   number, text ("12.5", "-3e2"), boolean (1 / 0), currency (amount),
//                             json (a JSON number)
//   to text     (toText):     number, text, boolean, datetime, currency ("12.5 USD"), json (JSON text)
//   to boolean  (toBoolean):  boolean, text ("true" / "false", any case), number (0 is false),
//                             json (a JSON boolean)
//   to datetime (toDate):     datetime, text (UTC ISO 8601 "…Z", or a date "2026-12-22" = midnight UTC)
//   to currency (toCurrency): currency of the configured code, number, text (number text)
//   to json     (jsonParse):  text (parsed as JSON), json
// Text is parsed without locale rules: no thousands separators, no decimal commas.
import {
  ConvertConfig,
  UtcDateTime,
  maxJsonDepth,
  type CellValue,
  type CurrencyCode,
  type ValueKind,
} from '@livetables/contracts';
import type { Decimal } from 'decimal.js';
import { defineBlock, input, valueOutput, type BlockContext, type ConfigOf } from './define.js';
import { currencyMismatch, invalidValue, typeMismatch } from './errors.js';
import { decimalOf, decimalString, numericValue, parseNumberText } from './numbers.js';

type Target = ConfigOf<'convert'>['to'];

const PORT = 'value';

/** Source types each conversion accepts; `array` has no conversion. */
const SOURCES: Readonly<Record<Exclude<Target, 'array'>, readonly ValueKind[]>> = {
  number: ['number', 'text', 'boolean', 'currency', 'json'],
  text: ['number', 'text', 'boolean', 'datetime', 'currency', 'json'],
  boolean: ['boolean', 'text', 'number', 'json'],
  datetime: ['datetime', 'text'],
  currency: ['currency', 'number', 'text'],
  json: ['text', 'json'],
};

/** The source types each convert target accepts (for suggesting a conversion). */
export { SOURCES as CONVERSION_SOURCES };

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const numberFromText = (context: BlockContext, text: string): Decimal => {
  const parsed = parseNumberText(text);
  if (parsed === undefined) return invalidValue(context, PORT, 'notANumber');
  return parsed.isFinite() ? parsed : invalidValue(context, PORT, 'overflow');
};

const toNumber = (context: BlockContext, value: CellValue): Decimal => {
  switch (value.type) {
    case 'number':
      return decimalOf(context, PORT, value.value);
    case 'currency':
      return decimalOf(context, PORT, value.amount);
    case 'text':
      return numberFromText(context, value.value);
    case 'boolean':
      return decimalOf(context, PORT, value.value ? '1' : '0');
    case 'json':
      return typeof value.value === 'number'
        ? decimalOf(context, PORT, String(value.value))
        : invalidValue(context, PORT, 'notANumber');
    default:
      return typeMismatch(context, PORT, SOURCES.number, value.type);
  }
};

/** Text form of a value, as convert to text gives it (used for templates too). */
export const toText = (context: BlockContext, value: CellValue): string => {
  switch (value.type) {
    case 'text':
      return value.value;
    case 'number':
      return decimalString(context, PORT, decimalOf(context, PORT, value.value));
    case 'boolean':
      return value.value ? 'true' : 'false';
    case 'datetime':
      return value.value;
    case 'currency':
      return `${decimalString(context, PORT, decimalOf(context, PORT, value.amount))} ${value.currency}`;
    case 'json':
      return JSON.stringify(value.value);
    default:
      return typeMismatch(context, PORT, SOURCES.text, value.type);
  }
};

const toBoolean = (context: BlockContext, value: CellValue): boolean => {
  switch (value.type) {
    case 'boolean':
      return value.value;
    case 'number':
      return !decimalOf(context, PORT, value.value).isZero();
    case 'text': {
      const word = value.value.trim().toLowerCase();
      if (word === 'true') return true;
      if (word === 'false') return false;
      return invalidValue(context, PORT, 'notABoolean');
    }
    case 'json':
      return typeof value.value === 'boolean'
        ? value.value
        : invalidValue(context, PORT, 'notABoolean');
    default:
      return typeMismatch(context, PORT, SOURCES.boolean, value.type);
  }
};

const toDate = (context: BlockContext, value: CellValue): string => {
  if (value.type === 'datetime') return value.value;
  if (value.type !== 'text') return typeMismatch(context, PORT, SOURCES.datetime, value.type);
  const text = value.value.trim();
  const candidate = DATE_ONLY.test(text) ? `${text}T00:00:00Z` : text;
  // The contracts schema checks the format and the calendar (no 2026-02-30).
  return UtcDateTime.safeParse(candidate).success
    ? candidate
    : invalidValue(context, PORT, 'notADate');
};

const toCurrency = (context: BlockContext, value: CellValue, currency: CurrencyCode): CellValue => {
  switch (value.type) {
    case 'currency':
      if (value.currency !== currency)
        return currencyMismatch(context, PORT, currency, value.currency);
      return numericValue(context, PORT, decimalOf(context, PORT, value.amount), currency);
    case 'number':
      return numericValue(context, PORT, decimalOf(context, PORT, value.value), currency);
    case 'text':
      return numericValue(context, PORT, numberFromText(context, value.value), currency);
    default:
      return typeMismatch(context, PORT, SOURCES.currency, value.type);
  }
};

type Json = Extract<CellValue, { type: 'json' }>['value'];

/**
 * Checks parsed JSON without recursion: nesting at most `maxJsonDepth`, and only finite numbers
 * (JSON.parse turns 1e400 into Infinity, which is not a JSON value).
 */
const jsonProblem = (root: unknown): 'tooDeep' | 'invalidJson' | undefined => {
  const stack: { readonly value: unknown; readonly depth: number }[] = [{ value: root, depth: 0 }];
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const { value } = item;
    if (typeof value === 'number' && !Number.isFinite(value)) return 'invalidJson';
    if (value === null || typeof value !== 'object') continue;
    const depth = item.depth + 1;
    if (depth > maxJsonDepth) return 'tooDeep';
    for (const child of Object.values(value)) stack.push({ value: child, depth });
  }
  return undefined;
};

const jsonParse = (context: BlockContext, value: CellValue): CellValue => {
  if (value.type === 'json') return value;
  if (value.type !== 'text') return typeMismatch(context, PORT, SOURCES.json, value.type);
  let parsed: unknown;
  try {
    // JSON.parse only builds data (never runs code); "__proto__" stays an ordinary own key.
    parsed = JSON.parse(value.value);
  } catch {
    return invalidValue(context, PORT, 'invalidJson');
  }
  const problem = jsonProblem(parsed);
  if (problem !== undefined) return invalidValue(context, PORT, problem);
  // Checked above: plain JSON data only (null, booleans, finite numbers, strings, arrays, objects).
  return { type: 'json', value: parsed as Json };
};
export const convertBlock = defineBlock({
  kind: 'convert',
  configSchema: ConvertConfig,
  checkConfig: ({ to, currency }) => {
    if (to === 'array') return { path: ['to'], reason: 'unsupportedConversion' };
    if (to === 'currency' && currency === undefined)
      return { path: ['currency'], reason: 'currencyRequired' };
    if (to !== 'currency' && currency !== undefined) {
      return { path: ['currency'], reason: 'currencyOnlyForCurrency' };
    }
    return undefined;
  },
  inputs: ({ to }) => [{ key: PORT, types: to === 'array' ? [] : SOURCES[to] }],
  outputs: ({ to }) => [{ key: PORT, types: [to] }],
  evaluate: ({ to, currency }, inputs, context) => {
    const value = input(inputs, PORT);
    switch (to) {
      case 'number':
        return valueOutput({
          type: 'number',
          value: decimalString(context, PORT, toNumber(context, value)),
        });
      case 'text':
        return valueOutput({ type: 'text', value: toText(context, value) });
      case 'boolean':
        return valueOutput({ type: 'boolean', value: toBoolean(context, value) });
      case 'datetime':
        return valueOutput({ type: 'datetime', value: toDate(context, value) });
      case 'currency':
        if (currency === undefined) throw new Error('convert: checkConfig requires a currency');
        return valueOutput(toCurrency(context, value, currency));
      case 'json':
        return valueOutput(jsonParse(context, value));
      case 'array':
        throw new Error('convert: array conversion is rejected by checkConfig');
    }
  },
});
