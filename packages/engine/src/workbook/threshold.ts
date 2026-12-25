// The change threshold of live cells (CellSettings.changeThresholdPercent): a new value from an
// external API is published only when it differs enough from the last published one. Numbers
// and currency amounts are compared in decimal arithmetic; any other change always counts.
import type { CellValue } from '@livetables/contracts';
import type { Decimal } from 'decimal.js';
import { Dec } from '../blocks/numbers.js';

/** A number or currency amount (with its currency), or null for any other value. */
const amountOf = (value: CellValue): { amount: Decimal; currency: string | null } | null => {
  if (value.type === 'number') return { amount: new Dec(value.value), currency: null };
  if (value.type === 'currency') return { amount: new Dec(value.amount), currency: value.currency };
  return null;
};

const sameValue = (a: CellValue, b: CellValue): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Whether `next` should replace `previous`: it differs, and when both are numbers (or amounts of
 * the same currency) by at least `thresholdPercent` percent of `previous`. A change away from
 * zero, a change of type or currency, and any change with a threshold of 0 always count.
 */
export const isSignificantChange = (
  previous: CellValue,
  next: CellValue,
  thresholdPercent: number,
): boolean => {
  const before = amountOf(previous);
  const after = amountOf(next);
  if (before === null || after === null || before.currency !== after.currency) {
    return !sameValue(previous, next);
  }
  const change = after.amount.minus(before.amount).abs();
  if (change.isZero()) return false;
  if (before.amount.isZero() || thresholdPercent <= 0) return true;
  return change.times(100).gte(before.amount.abs().times(new Dec(thresholdPercent)));
};
