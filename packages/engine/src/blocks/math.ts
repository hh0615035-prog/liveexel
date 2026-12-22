// Math blocks on numbers and currency amounts. Currency rules (no exchange rates, so mixed
// codes are always refused):
//   add, subtract, min, max, modulo: currency with currency of the same code → currency
//   multiply: currency × number or number × currency → currency (never currency × currency)
//   divide: currency ÷ number → currency; currency ÷ currency (same code) → number (a ratio)
//   modulo: currency mod number → currency
//   abs, round, floor, ceil: keep the currency
//   power: numbers only
// Mixing a number and a currency anywhere else is a type mismatch: no implicit conversion.
import { MathConfig, type CellValue, type CurrencyCode } from '@livetables/contracts';
import type { Decimal } from 'decimal.js';
import { VALUES_PORT, aggregate, itemsOf } from './aggregate.js';
import {
  defineBlock,
  input,
  valueOutput,
  type BlockContext,
  type ConfigOf,
  type PortSpec,
} from './define.js';
import { currencyMismatch, divisionByZero, typeMismatch } from './errors.js';
import { NUMERIC_KINDS, numericOf, numericValue, roundingOf, type Numeric } from './numbers.js';

type MathOp = ConfigOf<'math'>['op'];

const BINARY_OPS = new Set<MathOp>([
  'add',
  'subtract',
  'multiply',
  'divide',
  'modulo',
  'min',
  'max',
]);
const UNARY_OPS = new Set<MathOp>(['abs', 'round', 'floor', 'ceil']);

const LEFT = 'left';
const RIGHT = 'right';

/** Requires both operands to be numbers, or currency amounts with the same code. */
const requireSameKind = (context: BlockContext, left: Numeric, right: Numeric): void => {
  if (left.currency === undefined && right.currency !== undefined) {
    typeMismatch(context, RIGHT, ['number'], 'currency');
  }
  if (left.currency !== undefined && right.currency === undefined) {
    typeMismatch(context, RIGHT, ['currency'], 'number');
  }
  if (
    left.currency !== undefined &&
    right.currency !== undefined &&
    left.currency !== right.currency
  ) {
    currencyMismatch(context, RIGHT, left.currency, right.currency);
  }
};

const binary = (context: BlockContext, op: MathOp, left: Numeric, right: Numeric): CellValue => {
  const out = (amount: Decimal, currency: CurrencyCode | undefined) =>
    numericValue(context, 'value', amount, currency);

  switch (op) {
    case 'add':
      requireSameKind(context, left, right);
      return out(left.amount.plus(right.amount), left.currency);
    case 'subtract':
      requireSameKind(context, left, right);
      return out(left.amount.minus(right.amount), left.currency);
    case 'min':
      requireSameKind(context, left, right);
      return out(right.amount.lt(left.amount) ? right.amount : left.amount, left.currency);
    case 'max':
      requireSameKind(context, left, right);
      return out(right.amount.gt(left.amount) ? right.amount : left.amount, left.currency);
    case 'multiply':
      if (left.currency !== undefined && right.currency !== undefined) {
        typeMismatch(context, RIGHT, ['number'], 'currency');
      }
      return out(left.amount.times(right.amount), left.currency ?? right.currency);
    case 'divide':
    case 'modulo': {
      if (right.currency !== undefined) {
        if (left.currency === undefined) typeMismatch(context, RIGHT, ['number'], 'currency');
        else if (left.currency !== right.currency) {
          currencyMismatch(context, RIGHT, left.currency, right.currency);
        }
      }
      if (right.amount.isZero()) divisionByZero(context, RIGHT);
      if (op === 'modulo') return out(left.amount.mod(right.amount), left.currency);
      // currency ÷ currency of the same code is a plain ratio.
      const ratio = right.currency !== undefined;
      return out(left.amount.div(right.amount), ratio ? undefined : left.currency);
    }
    default:
      throw new Error(`binary: ${op} is not a binary operator`);
  }
};

const unary = (context: BlockContext, config: ConfigOf<'math'>, value: Numeric): CellValue => {
  const out = (amount: Decimal) => numericValue(context, 'value', amount, value.currency);
  switch (config.op) {
    case 'abs':
      return out(value.amount.abs());
    case 'floor':
      return out(value.amount.floor());
    case 'ceil':
      return out(value.amount.ceil());
    case 'round':
      return out(
        value.amount.toDecimalPlaces(
          config.decimals ?? 0,
          roundingOf(config.rounding ?? 'halfAwayFromZero'),
        ),
      );
    default:
      throw new Error(`unary: ${config.op} is not a unary operator`);
  }
};

const power = (context: BlockContext, base: Decimal, exponent: Decimal): CellValue => {
  if (base.isZero() && exponent.isNegative()) return divisionByZero(context, 'base');
  // A negative base with a fractional exponent has no real result (decimal.js gives NaN).
  return numericValue(context, 'value', base.pow(exponent), undefined);
};

export const mathBlock = defineBlock({
  kind: 'math',
  configSchema: MathConfig,
  checkConfig: (config) => {
    if (config.op === 'round') return undefined;
    if (config.decimals !== undefined)
      return { path: ['decimals'], reason: 'roundingOptionsOnlyForRound' };
    if (config.rounding !== undefined)
      return { path: ['rounding'], reason: 'roundingOptionsOnlyForRound' };
    return undefined;
  },
  inputs: ({ op }): readonly PortSpec[] => {
    if (BINARY_OPS.has(op)) {
      return [
        { key: LEFT, types: NUMERIC_KINDS },
        { key: RIGHT, types: NUMERIC_KINDS },
      ];
    }
    if (UNARY_OPS.has(op)) return [{ key: 'value', types: NUMERIC_KINDS }];
    if (op === 'power') {
      return [
        { key: 'base', types: ['number'] },
        { key: 'exponent', types: ['number'] },
      ];
    }
    return [VALUES_PORT];
  },
  outputs: ({ op }) => [{ key: 'value', types: op === 'power' ? ['number'] : NUMERIC_KINDS }],
  evaluate: (config, inputs, context) => {
    const { op } = config;
    if (BINARY_OPS.has(op)) {
      const left = numericOf(context, LEFT, input(inputs, LEFT));
      const right = numericOf(context, RIGHT, input(inputs, RIGHT));
      return valueOutput(binary(context, op, left, right));
    }
    if (UNARY_OPS.has(op)) {
      return valueOutput(
        unary(context, config, numericOf(context, 'value', input(inputs, 'value'))),
      );
    }
    if (op === 'power') {
      const base = numericOf(context, 'base', input(inputs, 'base'));
      const exponent = numericOf(context, 'exponent', input(inputs, 'exponent'));
      return valueOutput(power(context, base.amount, exponent.amount));
    }
    if (op === 'sum' || op === 'average') {
      return valueOutput(aggregate(context, op, itemsOf(input(inputs, VALUES_PORT.key))));
    }
    throw new Error(`math: unhandled operator ${op}`);
  },
});
