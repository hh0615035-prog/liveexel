import { CellValue, ColumnType } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { LOCALES, translatorFor, type Locale } from '../i18n/translate.js';
import {
  cellFormatFor,
  dateFormatOf,
  formatCurrency,
  formatDateTime,
  formatNumber,
  localeRulesOf,
  longDate,
  numberFormatOf,
  numberFormatPattern,
  parseLocaleDate,
  parseLocaleNumber,
  type CellFormat,
} from './locale-format.js';
import { BOOLEAN_WORDS, cellWordsOf } from './words.js';

/** Intl puts no-break spaces in numbers and times; tests compare with plain spaces. */
const plain = (text: string): string => text.replace(/[\u00A0\u202F]/g, ' ');
const formatOf = (locale: Locale): CellFormat =>
  cellFormatFor(locale, cellWordsOf(translatorFor(locale)), BOOLEAN_WORDS);
const EMPTY: CellValue = { type: 'empty' };
const en = formatOf('en');
const ru = formatOf('ru');
const es = formatOf('es');
const rules = { en: localeRulesOf('en'), ru: localeRulesOf('ru'), es: localeRulesOf('es') };

describe('localeRulesOf', () => {
  it('reads separators and date order from Intl', () => {
    expect(rules.en).toMatchObject({
      decimal: '.',
      group: ',',
      dateOrder: ['month', 'day', 'year'],
      dateSeparator: '/',
    });
    expect({ ...rules.ru, group: plain(rules.ru.group) }).toMatchObject({
      decimal: ',',
      group: ' ',
      dateOrder: ['day', 'month', 'year'],
      dateSeparator: '.',
    });
    expect(rules.es).toMatchObject({
      decimal: ',',
      group: '.',
      dateOrder: ['day', 'month', 'year'],
      dateSeparator: '/',
    });
  });

  it('is cached per locale', () => {
    expect(localeRulesOf('en')).toBe(rules.en);
  });
});

describe('column formats', () => {
  it.each([
    [undefined, { grouping: true }],
    ['#,##0.00', { grouping: true, decimals: 2 }],
    ['0', { grouping: false, decimals: 0 }],
    ['#,##0', { grouping: true, decimals: 0 }],
    ['0.#', { grouping: false }],
    ['0.0000000000', { grouping: false, decimals: 10 }],
    ['@', { grouping: true }],
    ['0.00000000000', { grouping: true }],
    ['yyyy-MM-dd', { grouping: true }],
  ])('number format %j → %j', (format, spec) => {
    expect(numberFormatOf(format)).toEqual(spec);
  });

  it('writes a number format back as the pattern it reads', () => {
    for (const pattern of ['#,##0.00', '0', '#,##0', '0.#', '0.000']) {
      expect(numberFormatPattern(numberFormatOf(pattern))).toBe(pattern);
    }
    expect(numberFormatPattern({ grouping: true })).toBeNull();
  });

  it('reads date formats', () => {
    expect(dateFormatOf('date')).toBe('date');
    expect(dateFormatOf('datetime')).toBe('datetime');
    expect(dateFormatOf('yyyy-MM-dd')).toBeUndefined();
    expect(dateFormatOf(undefined)).toBeUndefined();
  });
});

describe('display through Intl', () => {
  it('shows numbers with the locale separators, never dropping digits by default', () => {
    expect(formatNumber(rules.en, '1234.5', { grouping: true })).toBe('1,234.5');
    expect(plain(formatNumber(rules.ru, '1234.5', { grouping: true }))).toBe('1 234,5');
    expect(formatNumber(rules.es, '-1234567', { grouping: true })).toBe('-1.234.567');
    expect(formatNumber(rules.en, '0.123456789012345678901', { grouping: true })).toBe(
      '0.123456789012345678901',
    );
    expect(formatNumber(rules.en, '12345678901234567890.5', { grouping: false })).toBe(
      '12345678901234567890.5',
    );
  });

  it('rounds and pads to fixed places only when the format asks', () => {
    expect(formatNumber(rules.en, '2.345', { grouping: true, decimals: 2 })).toBe('2.35');
    expect(formatNumber(rules.en, '1234', { grouping: false, decimals: 2 })).toBe('1234.00');
  });

  it('shows amounts with the currency, at least its usual places', () => {
    expect(formatCurrency(rules.en, '1234.5', 'USD', { grouping: true })).toBe('$1,234.50');
    expect(plain(formatCurrency(rules.ru, '1234.5', 'USD', { grouping: true }))).toBe('1 234,50 $');
    expect(plain(formatCurrency(rules.es, '-3.505', 'EUR', { grouping: true }))).toBe('-3,505 €');
    expect(formatCurrency(rules.en, '1200', 'JPY', { grouping: true })).toBe('¥1,200');
    expect(formatCurrency(rules.en, '3.5', 'USD', { grouping: false, decimals: 0 })).toBe('$4');
  });

  it('shows dates in UTC with the locale order, and the time unless it is midnight', () => {
    expect(formatDateTime(rules.en, '2026-12-23T00:00:00Z', undefined)).toBe('12/23/2026');
    expect(plain(formatDateTime(rules.en, '2026-12-23T14:30:00Z', undefined))).toBe(
      '12/23/2026, 2:30 PM UTC',
    );
    expect(formatDateTime(rules.ru, '2026-12-23T14:30:00Z', undefined)).toBe(
      '23.12.2026, 14:30 UTC',
    );
    expect(formatDateTime(rules.es, '2026-12-23T14:30:00Z', 'date')).toBe('23/12/2026');
    expect(formatDateTime(rules.es, '2026-12-23T00:00:00Z', 'datetime')).toBe(
      '23/12/2026, 0:00 UTC',
    );
    expect(formatDateTime(rules.ru, '2026-12-23T14:30:05Z', undefined)).toBe(
      '23.12.2026, 14:30:05 UTC',
    );
  });

  it('writes dates out in words for hints', () => {
    expect(longDate(rules.en, '2026-03-04T00:00:00Z')).toBe('March 4, 2026');
    expect(longDate(rules.es, '2026-03-04T00:00:00Z')).toBe('4 de marzo de 2026');
  });
});

describe('parseLocaleNumber (strict, by the locale)', () => {
  it.each([
    ['en', '1,234.5', '1234.5'],
    ['en', '1234.5', '1234.5'],
    ['en', ' +007 ', '7'],
    ['en', '-0.50', '-0.50'],
    ['en', '\u22125', '-5'],
    ['en', '1,234,567', '1234567'],
    ['ru', '1 234,5', '1234.5'],
    ['ru', '1\u00A0234,5', '1234.5'],
    ['ru', '1\u202F234', '1234'],
    ['ru', '12,5', '12.5'],
    ['es', '1.234,5', '1234.5'],
    ['es', '1234,5', '1234.5'],
  ] as const)('%s: %j → %s', (locale, text, value) => {
    expect(parseLocaleNumber(text, rules[locale])?.value).toBe(value);
  });

  it.each([
    ['en', '1234,5'],
    ['en', '1,23'],
    ['en', '12,34.5'],
    ['en', '1 234'],
    ['ru', '1.5'],
    ['ru', '1,234.5'],
    ['es', '1.5'],
    ['es', '1,234.5'],
    ['en', '1e5'],
    ['en', '12.'],
    ['en', '.5'],
    ['en', ''],
    ['en', 'abc'],
    ['en', '--1'],
    ['en', 'Infinity'],
  ] as const)('%s refuses %j', (locale, text) => {
    expect(parseLocaleNumber(text, rules[locale])).toBeUndefined();
  });

  it('flags a lone separator before three digits, which other locales read differently', () => {
    expect(parseLocaleNumber('1,234', rules.en)).toEqual({ value: '1234', ambiguous: 'thousands' });
    expect(parseLocaleNumber('1.234', rules.en)).toEqual({ value: '1.234', ambiguous: 'decimal' });
    expect(parseLocaleNumber('1,234', rules.ru)).toEqual({ value: '1.234', ambiguous: 'decimal' });
    expect(parseLocaleNumber('-12.345', rules.es)).toEqual({
      value: '-12345',
      ambiguous: 'thousands',
    });
  });

  it('does not flag what only reads one way', () => {
    for (const text of ['1,234,567', '1,234.5', '12.5', '0.125', '1234.567', '1.2345']) {
      expect(parseLocaleNumber(text, rules.en)).not.toHaveProperty('ambiguous');
    }
    expect(parseLocaleNumber('1 234', rules.ru)).not.toHaveProperty('ambiguous');
  });
});

describe('parseLocaleDate', () => {
  it.each([
    ['en', '12/23/2026', '2026-12-23T00:00:00Z'],
    ['en', '12/23/2026 14:30', '2026-12-23T14:30:00Z'],
    ['en', '12/23/2026, 2:30 PM UTC', '2026-12-23T14:30:00Z'],
    ['en', '12/23/2026, 2:30\u202FPM UTC', '2026-12-23T14:30:00Z'],
    ['en', '12/23/2026 12:05 am', '2026-12-23T00:05:00Z'],
    ['en', '12/23/2026 12:05 PM', '2026-12-23T12:05:00Z'],
    ['en', '1/2/2026', '2026-01-02T00:00:00Z'],
    ['ru', '23.12.2026', '2026-12-23T00:00:00Z'],
    ['ru', '23.12.2026, 14:30:15 UTC', '2026-12-23T14:30:15Z'],
    ['ru', '23.12.2026 14:30:15.25', '2026-12-23T14:30:15.250Z'],
    ['es', '23/12/2026 9:05', '2026-12-23T09:05:00Z'],
    ['es', '29/02/2028', '2028-02-29T00:00:00Z'],
    ['ru', '29.02.2000', '2000-02-29T00:00:00Z'],
    ['ru', '31.12.2026 23:59:59', '2026-12-31T23:59:59Z'],
    ['es', '2026-12-23', '2026-12-23T00:00:00Z'],
    ['ru', '2026-12-23T10:00:00Z', '2026-12-23T10:00:00Z'],
  ] as const)('%s: %j → %s', (locale, text, value) => {
    expect(parseLocaleDate(text, rules[locale])?.value).toBe(value);
  });

  it.each([
    ['en', '23/12/2026'],
    ['en', '12.23.2026'],
    ['ru', '12/23/2026'],
    ['es', '23.12.2026'],
    ['es', '23/12/26'],
    ['es', '31/04/2026'],
    ['es', '29/02/2026'],
    ['es', '29/02/2100'],
    ['ru', '29.02.1900'],
    ['ru', '31.06.2026'],
    ['ru', '23.12.2026 10:00:60'],
    ['es', '23/13/2026'],
    ['es', '0/12/2026'],
    ['es', '23/12/2026 24:00'],
    ['es', '23/12/2026 10:60'],
    ['en', '12/23/2026 13:00 PM'],
    ['en', '12/23/2026 0:30 AM'],
    ['en', '2026-13-01'],
    ['en', '2026-12-23T10:00:00+02:00'],
    ['en', 'tomorrow'],
  ] as const)('%s refuses %j', (locale, text) => {
    expect(parseLocaleDate(text, rules[locale])).toBeUndefined();
  });

  it('flags a day and month that could be swapped, but not ISO dates or plain ones', () => {
    expect(parseLocaleDate('03/04/2026', rules.en)).toEqual({
      value: '2026-03-04T00:00:00Z',
      ambiguous: true,
    });
    expect(parseLocaleDate('03.04.2026', rules.ru)?.value).toBe('2026-04-03T00:00:00Z');
    expect(parseLocaleDate('03/03/2026', rules.en)?.ambiguous).toBe(false);
    expect(parseLocaleDate('03/13/2026', rules.en)?.ambiguous).toBe(false);
    expect(parseLocaleDate('2026-03-04', rules.en)?.ambiguous).toBe(false);
  });
});

describe('cellFormatFor', () => {
  it('shows cells by their column format, and words for booleans and lists', () => {
    expect(en.display({ type: 'number', value: '1234.5' }, { type: 'number' })).toBe('1,234.5');
    expect(
      en.display({ type: 'number', value: '1234.5' }, { type: 'number', format: '0.00' }),
    ).toBe('1234.50');
    expect(
      plain(
        ru.display(
          { type: 'currency', amount: '3.5', currency: 'USD' },
          { type: 'currency', format: '#,##0.000' },
        ),
      ),
    ).toBe('3,500 $');
    expect(
      es.display(
        { type: 'datetime', value: '2026-12-23T14:30:00Z' },
        { type: 'datetime', format: 'date' },
      ),
    ).toBe('23/12/2026');
    expect(ru.display({ type: 'boolean', value: false }, { type: 'boolean' })).toBe('ЛОЖЬ');
    expect(en.display({ type: 'text', value: '1234.5' }, { type: 'text' })).toBe('1234.5');
    expect(en.display(EMPTY, { type: 'number' })).toBe('');
  });

  it('edits in the locale form without grouping, and copies it with the formula guard', () => {
    expect(ru.edit({ type: 'number', value: '-1234.5' })).toBe('-1234,5');
    expect(es.edit({ type: 'currency', amount: '3.5', currency: 'EUR' })).toBe('3,5 EUR');
    expect(en.edit({ type: 'datetime', value: '2026-12-23T00:00:00Z' })).toBe('12/23/2026');
    expect(ru.edit({ type: 'datetime', value: '2026-12-23T14:30:00Z' })).toBe('23.12.2026 14:30');
    expect(ru.edit({ type: 'datetime', value: '2026-12-23T14:30:00.250Z' })).toBe(
      '23.12.2026 14:30:00.250',
    );
    expect(ru.copy({ type: 'number', value: '-5.25' })).toBe('-5,25');
    expect(en.copy({ type: 'currency', amount: '-5', currency: 'USD' })).toBe("'-5 USD");
    expect(en.copy({ type: 'text', value: '=1+1' })).toBe("'=1+1");
  });

  const samples: readonly CellValue[] = [
    { type: 'number', value: '-1234.50' },
    { type: 'number', value: '0.000001' },
    { type: 'text', value: ' x ' },
    { type: 'boolean', value: true },
    { type: 'datetime', value: '2026-12-23T10:00:00Z' },
    { type: 'datetime', value: '2026-01-02T00:00:00Z' },
    { type: 'datetime', value: '2026-12-23T10:00:05.125Z' },
    { type: 'currency', amount: '12.6', currency: 'USD' },
    { type: 'json', value: { a: 1 } },
  ];

  it.each(LOCALES)('%s reads back what it writes for editing, for every type', (locale) => {
    const format = formatOf(locale);
    for (const sample of samples) {
      const type = sample.type as ColumnType;
      const parsed = format.parse(format.edit(sample), type, EMPTY);
      expect(parsed.ok && parsed.value).toEqual(sample);
    }
  });

  it('clears the cell on empty text, whatever the type', () => {
    for (const type of ColumnType.options) {
      expect(en.parse('  ', type, EMPTY)).toEqual({ ok: true, value: EMPTY });
    }
  });

  it('keeps text as typed, and parses booleans in any language', () => {
    expect(en.parse(' <b> ', 'text', EMPTY)).toEqual({
      ok: true,
      value: { type: 'text', value: ' <b> ' },
    });
    expect(ru.parse('true', 'boolean', EMPTY)).toEqual({
      ok: true,
      value: { type: 'boolean', value: true },
    });
  });

  it('explains a refusal with an example in the locale', () => {
    const number = ru.parse('1.5', 'number', EMPTY);
    expect(!number.ok && number.error.key).toBe('grid.edit.invalid.number');
    expect(!number.ok && plain(String(number.error.params?.['example']))).toBe('1 234,5');
    const currency = en.parse('12 dollars', 'currency', EMPTY);
    expect(!currency.ok && currency.error).toEqual({
      key: 'grid.edit.invalid.currency',
      params: { example: '1,234.50 USD' },
    });
    const date = es.parse('12/23/2026', 'datetime', EMPTY);
    expect(!date.ok && date.error).toEqual({
      key: 'grid.edit.invalid.datetime',
      params: { date: '23/12/2026', dateTime: '23/12/2026 14:30' },
    });
    const boolean = ru.parse('yes', 'boolean', EMPTY);
    expect(!boolean.ok && boolean.error).toEqual({
      key: 'grid.edit.invalid.boolean',
      params: { true: 'ИСТИНА', false: 'ЛОЖЬ' },
    });
    expect(en.parse('{a: 1}', 'json', EMPTY)).toEqual({
      ok: false,
      error: { key: 'grid.edit.invalid.json' },
    });
    expect(en.parse('[1]', 'array', EMPTY)).toEqual({
      ok: false,
      error: { key: 'grid.edit.invalid.array' },
    });
  });

  it('reads ambiguous text by the locale and says how, as a hint', () => {
    expect(en.parse('1,234', 'number', EMPTY)).toEqual({
      ok: true,
      value: { type: 'number', value: '1234' },
      hint: { key: 'grid.edit.ambiguous.thousands', params: { value: '1234', separator: ',' } },
    });
    expect(ru.parse('1,234 USD', 'currency', EMPTY)).toEqual({
      ok: true,
      value: { type: 'currency', amount: '1.234', currency: 'USD' },
      hint: { key: 'grid.edit.ambiguous.decimal', params: { value: '1,234', separator: ',' } },
    });
    expect(en.parse('03/04/2026', 'datetime', EMPTY)).toEqual({
      ok: true,
      value: { type: 'datetime', value: '2026-03-04T00:00:00Z' },
      hint: { key: 'grid.edit.ambiguous.date', params: { value: 'March 4, 2026' } },
    });
    expect(en.parse('1,234.5', 'number', EMPTY)).not.toHaveProperty('hint');
  });

  it('reads amounts with a code before or after, or the cell currency alone or by symbol', () => {
    const usd: CellValue = { type: 'currency', amount: '1', currency: 'USD' };
    const value = (text: string, format: CellFormat, previous: CellValue = EMPTY) => {
      const parsed = format.parse(text, 'currency', previous);
      return parsed.ok ? parsed.value : parsed.error.key;
    };
    expect(value('eur 3.5', en)).toEqual({ type: 'currency', amount: '3.5', currency: 'EUR' });
    expect(value('-1USD', en)).toEqual({ type: 'currency', amount: '-1', currency: 'USD' });
    expect(value('7,25', ru, usd)).toEqual({ type: 'currency', amount: '7.25', currency: 'USD' });
    expect(value('$7.25', en, usd)).toEqual({ type: 'currency', amount: '7.25', currency: 'USD' });
    expect(value('7,25 US$', es, usd)).toEqual({
      type: 'currency',
      amount: '7.25',
      currency: 'USD',
    });
    expect(value('7.25', en)).toBe('grid.edit.invalid.currency');
    expect(value('USD', en)).toBe('grid.edit.invalid.currency');
  });

  it('keeps the stored form of a date-time that names the same moment', () => {
    const stored: CellValue = { type: 'datetime', value: '2026-12-23T10:00:00.000Z' };
    const parsed = en.parse('12/23/2026 10:00', 'datetime', stored);
    expect(parsed.ok && parsed.value).toBe(stored);
  });

  it('only produces values the contracts accept', () => {
    for (const [text, type] of [
      ['1,234.5', 'number'],
      ['12.50 USD', 'currency'],
      ['12/23/2026 9:00', 'datetime'],
    ] as const) {
      const parsed = en.parse(text, type, EMPTY);
      expect(parsed.ok && CellValue.safeParse(parsed.value).success).toBe(true);
    }
  });
});
