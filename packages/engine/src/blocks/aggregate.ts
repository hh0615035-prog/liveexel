// Column aggregates over the items of an array input: sum, average, count, min, max.
import { AggregateConfig, type CellValue, type CurrencyCode } from '@livetables/contracts';
import type { Decimal } from 'decimal.js';
import { defineBlock, input, valueOutput, type BlockContext, type PortSpec } from './define.js';
import { currencyMismatch, divisionByZero, typeMismatch } from './errors.js';
import { Dec, NUMERIC_KINDS, numericOf, numericValue } from './numbers.js';
import { EMPTY } from './values.js';

export type AggregateOp = 'sum' | 'average' | 'count' | 'min' | 'max';

/** The input port of every aggregate (and of math sum / average). */
export const VALUES_PORT: PortSpec = { key: 'values', types: ['array'] };

/**
 * Reads the numeric items of `items`. Empty items are skipped (blank cells of a column); every
 * other item must be a number, or every one a currency amount with the same code. The first
 * non-empty item decides which; a mismatch names the item's index.
 */
const numericItems = (
  context: BlockContext,
  items: readonly CellValue[],
): { readonly amounts: readonly Decimal[]; readonly currency: CurrencyCode | undefined } => {
  const amounts: Decimal[] = [];
  let first: CellValue | undefined;
  for (const [index, item] of items.entries()) {
    if (item.type === 'empty') continue;
    const numeric = numericOf(context, VALUES_PORT.key, item, index);
    if (first === undefined) {
      first = item;
    } else if (first.type !== item.type) {
      typeMismatch(context, VALUES_PORT.key, [first.type], item.type, index);
    } else if (
      first.type === 'currency' &&
      item.type === 'currency' &&
      first.currency !== item.currency
    ) {
      currencyMismatch(context, VALUES_PORT.key, first.currency, item.currency, index);
    }
    amounts.push(numeric.amount);
  }
  return { amounts, currency: first?.type === 'currency' ? first.currency : undefined };
};

/**
 * Aggregates an array. count: non-empty items of any type. sum of no items: 0. average of no
 * items: division by zero. min / max of no items: Empty.
 */
export const aggregate = (
  context: BlockContext,
  op: AggregateOp,
  items: readonly CellValue[],
): CellValue => {
  if (op === 'count') {
    const count = items.filter((item) => item.type !== 'empty').length;
    return { type: 'number', value: String(count) };
  }

  const { amounts, currency } = numericItems(context, items);
  const out = (amount: Decimal) => numericValue(context, 'value', amount, currency);
  switch (op) {
    case 'sum':
      return out(amounts.reduce((total, amount) => total.plus(amount), new Dec(0)));
    case 'average': {
      if (amounts.length === 0) return divisionByZero(context, VALUES_PORT.key);
      const total = amounts.reduce((sum, amount) => sum.plus(amount), new Dec(0));
      return out(total.div(amounts.length));
    }
    case 'min':
    case 'max': {
      const [head, ...rest] = amounts;
      if (head === undefined) return EMPTY;
      const pick = (best: Decimal, next: Decimal) =>
        (op === 'min' ? next.lt(best) : next.gt(best)) ? next : best;
      return out(rest.reduce(pick, head));
    }
  }
};

/** The array of the `values` input (the wrapper has checked its type). */
export const itemsOf = (value: CellValue): readonly CellValue[] =>
  value.type === 'array' ? value.items : [];

export const aggregateBlock = defineBlock({
  kind: 'aggregate',
  configSchema: AggregateConfig,
  inputs: () => [VALUES_PORT],
  outputs: ({ op }) => [{ key: 'value', types: op === 'count' ? ['number'] : NUMERIC_KINDS }],
  evaluate: ({ op }, inputs, context) =>
    valueOutput(aggregate(context, op, itemsOf(input(inputs, VALUES_PORT.key)))),
});
