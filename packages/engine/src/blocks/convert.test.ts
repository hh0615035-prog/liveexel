import { maxJsonDepth, type CellValue } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import {
  NODE_ID,
  array,
  bool,
  date,
  errorOf,
  json,
  money,
  num,
  run,
  text,
  valueOf,
} from './test-kit.js';

const convert = (to: string, value: CellValue, currency?: string) =>
  run('convert', currency === undefined ? { to } : { to, currency }, { value });

describe('convert: successful conversions', () => {
  it.each([
    // toNumber
    ['number', num('12.50'), num('12.5')],
    ['number', text(' -3.5 '), num('-3.5')],
    ['number', text('1e3'), num('1000')],
    ['number', text('.5'), num('0.5')],
    ['number', text('+7'), num('7')],
    ['number', bool(true), num('1')],
    ['number', bool(false), num('0')],
    ['number', money('9.99', 'EUR'), num('9.99')],
    ['number', json(42.5), num('42.5')],
    // toText
    ['text', num('12.50'), text('12.5')],
    ['text', bool(false), text('false')],
    ['text', date('2026-12-22T10:00:00Z'), text('2026-12-22T10:00:00Z')],
    ['text', money('12.50', 'USD'), text('12.5 USD')],
    ['text', json({ a: [1, 'x'] }), text('{"a":[1,"x"]}')],
    ['text', text('same'), text('same')],
    // toBoolean
    ['boolean', text(' TRUE '), bool(true)],
    ['boolean', text('false'), bool(false)],
    ['boolean', num('0'), bool(false)],
    ['boolean', num('-0.1'), bool(true)],
    ['boolean', json(true), bool(true)],
    // toDate
    ['datetime', text('2026-12-22T10:00:00Z'), date('2026-12-22T10:00:00Z')],
    ['datetime', text('2026-12-22T10:00:00.123Z'), date('2026-12-22T10:00:00.123Z')],
    ['datetime', text('2024-02-29'), date('2024-02-29T00:00:00Z')],
    ['datetime', date('2026-01-01T00:00:00Z'), date('2026-01-01T00:00:00Z')],
    // jsonParse
    ['json', text('{"a":1,"b":[true,null]}'), json({ a: 1, b: [true, null] })],
    ['json', text('"just text"'), json('just text')],
    ['json', json([1]), json([1])],
  ] as const)('%s(%j) = %j', (to, value, expected) => {
    expect(valueOf(convert(to, value))).toEqual(expected);
  });

  it.each([
    [num('12.5'), money('12.5', 'EUR')],
    [text('3'), money('3', 'EUR')],
    [money('7', 'EUR'), money('7', 'EUR')],
  ])('toCurrency(%j) = %j', (value, expected) => {
    expect(valueOf(convert('currency', value, 'EUR'))).toEqual(expected);
  });
});

describe('convert: failures', () => {
  it.each([
    ['number', text('abc'), 'notANumber'],
    ['number', text('1,234'), 'notANumber'],
    ['number', text(''), 'notANumber'],
    ['number', text('1e99999'), 'overflow'],
    ['number', json('12'), 'notANumber'],
    ['boolean', text('yes'), 'notABoolean'],
    ['boolean', json(1), 'notABoolean'],
    ['datetime', text('2026-02-30'), 'notADate'],
    ['datetime', text('2026-12-22T10:00:00+02:00'), 'notADate'],
    ['datetime', text('22.12.2026'), 'notADate'],
    ['json', text('{bad json}'), 'invalidJson'],
    ['json', text(''), 'invalidJson'],
  ] as const)('%s(%j) is InvalidValue %s', (to, value, reason) => {
    expect(errorOf(convert(to, value))).toEqual({
      code: 'InvalidValue',
      nodeId: NODE_ID,
      port: 'value',
      reason,
    });
  });

  it.each([
    ['datetime', num('1700000000')],
    ['number', date('2026-01-01T00:00:00Z')],
    ['json', num('1')],
    ['text', array()],
    ['boolean', money('1')],
  ] as const)('%s does not accept %j', (to, value) => {
    expect(errorOf(convert(to, value))).toMatchObject({
      code: 'TypeMismatch',
      port: 'value',
      actual: value.type,
    });
  });

  it('refuses to change the currency code', () => {
    expect(errorOf(convert('currency', money('1', 'USD'), 'EUR'))).toEqual({
      code: 'CurrencyMismatch',
      nodeId: NODE_ID,
      port: 'value',
      expected: 'EUR',
      actual: 'USD',
    });
  });

  it.each([
    [{ to: 'array' }, ['to'], 'unsupportedConversion'],
    [{ to: 'currency' }, ['currency'], 'currencyRequired'],
    [{ to: 'text', currency: 'USD' }, ['currency'], 'currencyOnlyForCurrency'],
    [{ to: 'currency', currency: 'usd' }, ['currency'], 'schema'],
    [{ to: 'empty' }, ['to'], 'schema'],
  ])('rejects config %j', (config, path, reason) => {
    expect(errorOf(run('convert', config, { value: num('1') }))).toEqual({
      code: 'InvalidConfig',
      nodeId: NODE_ID,
      path,
      reason,
    });
  });

  it(`jsonParse accepts nesting up to ${String(maxJsonDepth)} levels and rejects deeper`, () => {
    const nested = (depth: number) => `${'['.repeat(depth)}${']'.repeat(depth)}`;
    expect(valueOf(convert('json', text(nested(maxJsonDepth)))).type).toBe('json');
    expect(errorOf(convert('json', text(nested(maxJsonDepth + 1))))).toMatchObject({
      code: 'InvalidValue',
      reason: 'tooDeep',
    });
    // Very deep text must not overflow the stack: it is a value error, not a crash.
    expect(errorOf(convert('json', text(nested(200_000))))).toMatchObject({ code: 'InvalidValue' });
  });

  it('jsonParse rejects numbers JSON.parse turns into Infinity', () => {
    expect(errorOf(convert('json', text('[1e400]')))).toMatchObject({
      code: 'InvalidValue',
      reason: 'invalidJson',
    });
  });

  it('jsonParse builds data only: __proto__ stays an own key', () => {
    const value = valueOf(convert('json', text('{"__proto__":{"polluted":true}}')));
    expect(value.type === 'json' && Object.hasOwn(value.value as object, '__proto__')).toBe(true);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });
});
