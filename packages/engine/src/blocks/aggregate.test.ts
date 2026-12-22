import { describe, expect, it } from 'vitest';
import {
  NODE_ID,
  array,
  bool,
  empty,
  errorOf,
  money,
  num,
  run,
  text,
  valueOf,
} from './test-kit.js';

const aggregate = (op: string, values: ReturnType<typeof array>) =>
  run('aggregate', { op }, { values });

describe('column aggregates', () => {
  const column = array(num('3'), empty, num('1.5'), num('-2'), empty, num('10'));

  it.each([
    ['sum', num('12.5')],
    ['average', num('3.125')],
    ['count', num('4')],
    ['min', num('-2')],
    ['max', num('10')],
  ])('%s skips empty items', (op, expected) => {
    expect(valueOf(aggregate(op, column))).toEqual(expected);
  });

  it('keeps 20 significant digits', () => {
    expect(valueOf(aggregate('average', array(num('1'), num('1'), num('2'))))).toEqual(
      num('1.3333333333333333333'),
    );
    expect(valueOf(aggregate('sum', array(num('0.1'), num('0.2'), num('0.3'))))).toEqual(
      num('0.6'),
    );
  });

  it('aggregates amounts of one currency', () => {
    const amounts = array(money('1.10'), money('2.20'), empty);
    expect(valueOf(aggregate('sum', amounts))).toEqual(money('3.3'));
    expect(valueOf(aggregate('average', amounts))).toEqual(money('1.65'));
    expect(valueOf(aggregate('max', amounts))).toEqual(money('2.2'));
    expect(valueOf(aggregate('count', amounts))).toEqual(num('2'));
  });

  it('counts non-empty items of any type', () => {
    expect(valueOf(aggregate('count', array(text('a'), bool(false), empty, array())))).toEqual(
      num('3'),
    );
  });

  it.each([
    ['sum', num('0')],
    ['count', num('0')],
    ['min', empty],
    ['max', empty],
  ])('%s of a column with no values', (op, expected) => {
    expect(valueOf(aggregate(op, array(empty, empty)))).toEqual(expected);
    expect(valueOf(aggregate(op, array()))).toEqual(expected);
  });

  it('average of no values is a division by zero', () => {
    expect(errorOf(aggregate('average', array(empty)))).toEqual({
      code: 'DivisionByZero',
      nodeId: NODE_ID,
      port: 'values',
    });
  });

  it('names the offending item on a type mismatch', () => {
    expect(errorOf(aggregate('sum', array(num('1'), empty, text('2'))))).toEqual({
      code: 'TypeMismatch',
      nodeId: NODE_ID,
      port: 'values',
      expected: ['number', 'currency'],
      actual: 'text',
      index: 2,
    });
    expect(errorOf(aggregate('max', array(money('1'), num('2'))))).toEqual({
      code: 'TypeMismatch',
      nodeId: NODE_ID,
      port: 'values',
      expected: ['currency'],
      actual: 'number',
      index: 1,
    });
  });

  it('refuses mixed currency codes, naming the item', () => {
    expect(
      errorOf(aggregate('sum', array(money('1', 'USD'), money('1', 'USD'), money('1', 'EUR')))),
    ).toEqual({
      code: 'CurrencyMismatch',
      nodeId: NODE_ID,
      port: 'values',
      expected: 'USD',
      actual: 'EUR',
      index: 2,
    });
  });

  it('takes an array input only', () => {
    expect(errorOf(run('aggregate', { op: 'sum' }, { values: num('1') }))).toEqual({
      code: 'TypeMismatch',
      nodeId: NODE_ID,
      port: 'values',
      expected: ['array'],
      actual: 'number',
    });
  });

  it('gives Empty for an Empty column input', () => {
    expect(valueOf(run('aggregate', { op: 'count' }, { values: empty }))).toEqual(empty);
  });
});
