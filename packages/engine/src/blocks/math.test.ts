import { maxDecimalExponent } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import {
  NODE_ID,
  array,
  empty,
  errorOf,
  money,
  num,
  run,
  text,
  valueOf,
  type Inputs,
} from './test-kit.js';

const binary = (op: string, left: string, right: string) =>
  valueOf(run('math', { op }, { left: num(left), right: num(right) }));

describe('math on numbers', () => {
  it.each([
    ['add', '0.1', '0.2', '0.3'],
    ['add', '-5', '5', '0'],
    ['subtract', '0.3', '0.1', '0.2'],
    // Precision is significant digits, not decimal places.
    ['subtract', '1', '1.000000000000000000001', '-0.000000000000000000001'],
    ['multiply', '1.5', '2', '3'],
    ['multiply', '0', '-1', '0'],
    ['divide', '1', '3', '0.33333333333333333333'],
    ['divide', '2', '3', '0.66666666666666666667'],
    ['divide', '-2', '3', '-0.66666666666666666667'],
    ['divide', '10', '4', '2.5'],
    ['modulo', '7', '3', '1'],
    ['modulo', '-7', '3', '-1'],
    ['modulo', '7', '-3', '1'],
    ['modulo', '5.5', '2', '1.5'],
    ['min', '2', '10', '2'],
    ['max', '2', '10', '10'],
    ['min', '-0.5', '-0.25', '-0.5'],
    // 20 significant digits, half away from zero.
    ['add', '12345678901234567890123', '1', '12345678901234567890000'],
    ['add', '0.99999999999999999999', '0.000000000000000000005', '1'],
    // Exact ties at the 21st digit: half away from zero, not half to even.
    ['add', '1.0000000000000000002', '0.00000000000000000005', '1.0000000000000000003'],
    ['add', '-1.0000000000000000002', '-0.00000000000000000005', '-1.0000000000000000003'],
    ['multiply', '2.0000000000000000001', '2.5', '5.0000000000000000003'],
  ])('%s(%s, %s) = %s', (op, left, right, expected) => {
    expect(binary(op, left, right)).toEqual(num(expected));
  });

  it.each([
    ['2', '10', '1024'],
    ['2', '-1', '0.5'],
    ['0', '0', '1'],
    ['9', '0.5', '3'],
    ['1.1', '2', '1.21'],
  ])('power(%s, %s) = %s', (base, exponent, expected) => {
    expect(
      valueOf(run('math', { op: 'power' }, { base: num(base), exponent: num(exponent) })),
    ).toEqual(num(expected));
  });

  it.each([
    ['abs', '-3.5', '3.5'],
    ['abs', '0', '0'],
    ['floor', '-1.5', '-2'],
    ['floor', '1.9', '1'],
    ['floor', '2', '2'],
    ['ceil', '-1.5', '-1'],
    ['ceil', '1.1', '2'],
  ])('%s(%s) = %s', (op, value, expected) => {
    expect(valueOf(run('math', { op }, { value: num(value) }))).toEqual(num(expected));
  });

  it.each([
    // [value, decimals, rounding, expected]
    ['2.5', undefined, undefined, '3'],
    ['-2.5', undefined, undefined, '-3'],
    ['2.4', undefined, undefined, '2'],
    ['2.5', undefined, 'halfAwayFromZero', '3'],
    ['2.5', undefined, 'halfEven', '2'],
    ['3.5', undefined, 'halfEven', '4'],
    ['-2.5', undefined, 'halfEven', '-2'],
    ['1.005', 2, undefined, '1.01'],
    ['1.005', 2, 'halfEven', '1'],
    ['1.015', 2, 'halfEven', '1.02'],
    ['1.23456', 3, undefined, '1.235'],
    ['-0.4', undefined, undefined, '0'],
  ] as const)('round(%s, decimals %s, %s) = %s', (value, decimals, rounding, expected) => {
    const config = {
      op: 'round',
      ...(decimals === undefined ? {} : { decimals }),
      ...(rounding === undefined ? {} : { rounding }),
    };
    expect(valueOf(run('math', config, { value: num(value) }))).toEqual(num(expected));
  });

  it('sums and averages an array (math sum / average)', () => {
    const values = array(num('1'), empty, num('2'), num('4'));
    expect(valueOf(run('math', { op: 'sum' }, { values }))).toEqual(num('7'));
    expect(valueOf(run('math', { op: 'average' }, { values }))).toEqual(
      num('2.3333333333333333333'),
    );
  });
});

describe('math errors', () => {
  it.each([
    ['divide', { left: num('1'), right: num('0') }, 'right'],
    ['divide', { left: num('0'), right: num('0.000') }, 'right'],
    ['modulo', { left: num('1'), right: num('0') }, 'right'],
    ['power', { base: num('0'), exponent: num('-1') }, 'base'],
  ] as const)('%s by zero is DivisionByZero on its port', (op, inputs: Inputs, port) => {
    expect(errorOf(run('math', { op }, inputs))).toEqual({
      code: 'DivisionByZero',
      nodeId: NODE_ID,
      port,
    });
  });

  it('a negative base with a fractional exponent has no real result', () => {
    expect(
      errorOf(run('math', { op: 'power' }, { base: num('-8'), exponent: num('0.5') })),
    ).toEqual({
      code: 'InvalidValue',
      nodeId: NODE_ID,
      port: 'value',
      reason: 'undefinedResult',
    });
  });

  it(`overflows past 10^${String(maxDecimalExponent)}`, () => {
    const atLimit = valueOf(
      run('math', { op: 'power' }, { base: num('10'), exponent: num(String(maxDecimalExponent)) }),
    );
    expect(atLimit.type === 'number' && atLimit.value.length).toBe(maxDecimalExponent + 1);
    const over = run(
      'math',
      { op: 'power' },
      { base: num('10'), exponent: num(String(maxDecimalExponent + 1)) },
    );
    expect(errorOf(over)).toMatchObject({
      code: 'InvalidValue',
      port: 'value',
      reason: 'overflow',
    });
    const hugeInput = num(`1${'0'.repeat(maxDecimalExponent + 1)}`);
    expect(errorOf(run('math', { op: 'add' }, { left: hugeInput, right: num('1') }))).toMatchObject(
      {
        code: 'InvalidValue',
        port: 'left',
        reason: 'overflow',
      },
    );
  });

  it('underflows to zero instead of producing endless digits', () => {
    const tiny = run(
      'math',
      { op: 'power' },
      { base: num('10'), exponent: num(String(-maxDecimalExponent - 5)) },
    );
    expect(valueOf(tiny)).toEqual(num('0'));
  });

  it.each([
    [
      'text into a number port',
      { left: text('1'), right: num('1') },
      'left',
      ['number', 'currency'],
      'text',
    ],
    [
      'boolean into a number port',
      { left: num('1'), right: { type: 'boolean', value: true } },
      'right',
      ['number', 'currency'],
      'boolean',
    ],
  ] as const)('no implicit conversion: %s', (_name, inputs: Inputs, port, expected, actual) => {
    expect(errorOf(run('math', { op: 'add' }, inputs))).toEqual({
      code: 'TypeMismatch',
      nodeId: NODE_ID,
      port,
      expected,
      actual,
    });
  });

  it('rejects round options on other operators', () => {
    expect(errorOf(run('math', { op: 'add', decimals: 2 }))).toEqual({
      code: 'InvalidConfig',
      nodeId: NODE_ID,
      path: ['decimals'],
      reason: 'roundingOptionsOnlyForRound',
    });
    expect(errorOf(run('math', { op: 'floor', rounding: 'halfEven' }))).toMatchObject({
      path: ['rounding'],
      reason: 'roundingOptionsOnlyForRound',
    });
  });

  it('rejects an unknown operator by the contracts schema', () => {
    expect(errorOf(run('math', { op: 'sqrt' }))).toEqual({
      code: 'InvalidConfig',
      nodeId: NODE_ID,
      path: ['op'],
      reason: 'schema',
    });
  });
});

describe('currency math', () => {
  const usd = (amount: string) => money(amount, 'USD');
  const eur = (amount: string) => money(amount, 'EUR');
  const math = (op: string, left: ReturnType<typeof money>, right: ReturnType<typeof money>) =>
    run('math', { op }, { left, right });

  it.each([
    ['add', usd('1.25'), usd('2.5'), usd('3.75')],
    ['subtract', usd('1'), usd('2.5'), usd('-1.5')],
    ['min', usd('3'), usd('2'), usd('2')],
    ['max', usd('3'), usd('2'), usd('3')],
    ['multiply', usd('2.5'), num('3'), usd('7.5')],
    ['multiply', num('3'), usd('2.5'), usd('7.5')],
    ['divide', usd('10'), num('4'), usd('2.5')],
    ['divide', usd('10'), usd('4'), num('2.5')],
    ['modulo', usd('10'), num('3'), usd('1')],
    ['modulo', usd('10'), usd('3'), usd('1')],
  ])('%s(%j, %j) = %j', (op, left, right, expected) => {
    expect(valueOf(math(op, left, right))).toEqual(expected);
  });

  it.each(['add', 'subtract', 'min', 'max', 'divide', 'modulo'])(
    '%s refuses mixed currency codes',
    (op) => {
      expect(errorOf(math(op, usd('1'), eur('1')))).toEqual({
        code: 'CurrencyMismatch',
        nodeId: NODE_ID,
        port: 'right',
        expected: 'USD',
        actual: 'EUR',
      });
    },
  );

  it.each([
    ['add', usd('1'), num('1'), ['currency'], 'number'],
    ['add', num('1'), usd('1'), ['number'], 'currency'],
    ['subtract', usd('1'), num('1'), ['currency'], 'number'],
    ['multiply', usd('1'), usd('1'), ['number'], 'currency'],
    ['multiply', usd('1'), eur('1'), ['number'], 'currency'],
    ['divide', num('1'), usd('1'), ['number'], 'currency'],
    ['modulo', num('1'), usd('1'), ['number'], 'currency'],
  ] as const)('%s(%j, %j) is a type mismatch', (op, left, right, expected, actual) => {
    expect(errorOf(math(op, left, right))).toEqual({
      code: 'TypeMismatch',
      nodeId: NODE_ID,
      port: 'right',
      expected,
      actual,
    });
  });

  it('keeps the currency through abs, round, floor and ceil', () => {
    expect(valueOf(run('math', { op: 'abs' }, { value: usd('-2') }))).toEqual(usd('2'));
    expect(valueOf(run('math', { op: 'round', decimals: 2 }, { value: usd('2.345') }))).toEqual(
      usd('2.35'),
    );
    expect(
      valueOf(
        run('math', { op: 'round', decimals: 2, rounding: 'halfEven' }, { value: eur('2.345') }),
      ),
    ).toEqual(eur('2.34'));
    expect(valueOf(run('math', { op: 'floor' }, { value: eur('-0.5') }))).toEqual(eur('-1'));
  });

  it('power takes numbers only', () => {
    expect(
      errorOf(run('math', { op: 'power' }, { base: usd('2'), exponent: num('2') })),
    ).toMatchObject({
      code: 'TypeMismatch',
      port: 'base',
      expected: ['number'],
      actual: 'currency',
    });
  });

  it('divides a currency by zero as DivisionByZero', () => {
    expect(errorOf(math('divide', usd('1'), usd('0')))).toMatchObject({
      code: 'DivisionByZero',
      port: 'right',
    });
  });
});
