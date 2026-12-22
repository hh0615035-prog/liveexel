import { describe, expect, it } from 'vitest';
import {
  NODE_ID,
  array,
  bool,
  date,
  empty,
  errorOf,
  json,
  money,
  num,
  run,
  text,
  valueOf,
  type Inputs,
} from './test-kit.js';

const logic = (op: string, inputs: Inputs) => run('logic', { op }, inputs);

describe('boolean logic', () => {
  it.each([
    [true, true, true, true],
    [true, false, false, true],
    [false, true, false, true],
    [false, false, false, false],
  ])('%s and/or %s', (left, right, and, or) => {
    expect(valueOf(logic('and', { left: bool(left), right: bool(right) }))).toEqual(bool(and));
    expect(valueOf(logic('or', { left: bool(left), right: bool(right) }))).toEqual(bool(or));
  });

  it('not', () => {
    expect(valueOf(logic('not', { value: bool(true) }))).toEqual(bool(false));
    expect(valueOf(logic('not', { value: bool(false) }))).toEqual(bool(true));
  });

  it('never treats other types as booleans', () => {
    expect(errorOf(logic('and', { left: num('1'), right: bool(true) }))).toEqual({
      code: 'TypeMismatch',
      nodeId: NODE_ID,
      port: 'left',
      expected: ['boolean'],
      actual: 'number',
    });
    expect(errorOf(logic('not', { value: text('true') }))).toMatchObject({
      port: 'value',
      actual: 'text',
    });
  });
});

describe('if / else', () => {
  it('picks then or else by the condition', () => {
    expect(
      valueOf(logic('if', { condition: bool(true), then: text('yes'), else: num('0') })),
    ).toEqual(text('yes'));
    expect(
      valueOf(logic('if', { condition: bool(false), then: text('yes'), else: num('0') })),
    ).toEqual(num('0'));
  });

  it('requires a boolean condition', () => {
    expect(
      errorOf(logic('if', { condition: num('1'), then: num('1'), else: num('2') })),
    ).toMatchObject({
      code: 'TypeMismatch',
      port: 'condition',
    });
  });
});

describe('compare', () => {
  it.each([
    ['eq', num('1.0'), num('1'), true],
    ['eq', num('1'), num('2'), false],
    ['neq', num('1'), num('2'), true],
    ['eq', text('a'), text('a'), true],
    ['eq', text('a'), text('A'), false],
    ['eq', bool(true), bool(true), true],
    ['eq', money('1.50'), money('1.5'), true],
    ['eq', date('2026-12-22T10:00:00Z'), date('2026-12-22T10:00:00.000Z'), true],
    ['eq', date('2026-12-22T10:00:00.0001Z'), date('2026-12-22T10:00:00Z'), false],
    ['eq', json({ a: 1, b: [1, { c: null }] }), json({ b: [1, { c: null }], a: 1 }), true],
    ['eq', json({ a: 1 }), json({ a: 1, b: 2 }), false],
    ['eq', json([1, 2]), json([2, 1]), false],
    ['eq', array(num('1'), text('x')), array(num('1.0'), text('x')), true],
    ['eq', array(num('1')), array(num('1'), num('1')), false],
    ['lt', num('2'), num('10'), true],
    ['lte', num('2'), num('2.0'), true],
    ['gt', num('-1'), num('-2'), true],
    ['gte', num('-2'), num('-1'), false],
    ['lt', text('B'), text('a'), true],
    ['lt', text('10'), text('9'), true],
    ['lt', money('1'), money('2'), true],
    ['lt', date('2026-12-22T10:00:00.5Z'), date('2026-12-22T10:00:00.25Z'), false],
    ['gt', date('2026-12-23T00:00:00Z'), date('2026-12-22T23:59:59.999Z'), true],
  ] as const)('%s(%j, %j) = %s', (op, left, right, expected) => {
    expect(valueOf(logic(op, { left, right }))).toEqual(bool(expected));
  });

  it('refuses to compare different types (no implicit conversion)', () => {
    expect(errorOf(logic('eq', { left: num('1'), right: text('1') }))).toEqual({
      code: 'TypeMismatch',
      nodeId: NODE_ID,
      port: 'right',
      expected: ['number'],
      actual: 'text',
    });
    expect(errorOf(logic('lt', { left: money('1'), right: num('2') }))).toMatchObject({
      port: 'right',
      expected: ['currency'],
      actual: 'number',
    });
  });

  it('refuses to compare amounts in different currencies', () => {
    expect(errorOf(logic('eq', { left: money('1', 'USD'), right: money('1', 'EUR') }))).toEqual({
      code: 'CurrencyMismatch',
      nodeId: NODE_ID,
      port: 'right',
      expected: 'USD',
      actual: 'EUR',
    });
  });

  it('only orders numbers, amounts, text and date-times', () => {
    expect(errorOf(logic('lt', { left: bool(false), right: bool(true) }))).toEqual({
      code: 'TypeMismatch',
      nodeId: NODE_ID,
      port: 'left',
      expected: ['number', 'currency', 'text', 'datetime'],
      actual: 'boolean',
    });
  });

  it('reports numbers beyond the range instead of comparing them', () => {
    const huge = num(`1${'0'.repeat(1001)}`);
    expect(errorOf(logic('eq', { left: huge, right: num(`2${'0'.repeat(1001)}`) }))).toMatchObject({
      code: 'InvalidValue',
      port: 'left',
      reason: 'overflow',
    });
  });
});

describe('switch', () => {
  const cases = [num('1'), text('1'), money('5')];
  const inputs = (value: ReturnType<typeof num>): Inputs => ({
    value,
    case0: text('number one'),
    case1: text('text one'),
    case2: text('five dollars'),
    default: text('other'),
  });

  it.each([
    [num('1.00'), 'number one'],
    [text('1'), 'text one'],
    [money('5.0'), 'five dollars'],
    [money('5', 'EUR'), 'other'],
    [num('2'), 'other'],
    [bool(true), 'other'],
  ])('switch(%j) picks %s', (value, expected) => {
    expect(valueOf(run('switch', { cases }, inputs(value)))).toEqual(text(expected));
  });

  it('picks the first matching case', () => {
    const outcome = run(
      'switch',
      { cases: [num('1'), num('1')] },
      { value: num('1'), case0: text('first'), case1: text('second'), default: text('d') },
    );
    expect(valueOf(outcome)).toEqual(text('first'));
  });

  it('has a value port, one port per case and a default port', () => {
    const outcome = run('switch', { cases }, { ...inputs(num('1')), case1: empty });
    // Any Empty input (here an unused case) gives Empty: the block-wide Empty rule.
    expect(valueOf(outcome)).toEqual(empty);
  });

  it('rejects a switch without cases (contracts schema)', () => {
    expect(errorOf(run('switch', { cases: [] }))).toMatchObject({
      code: 'InvalidConfig',
      path: ['cases'],
      reason: 'schema',
    });
  });
});
