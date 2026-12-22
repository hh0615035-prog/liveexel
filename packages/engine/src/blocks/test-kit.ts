// Helpers for block tests only (excluded from the build by tsconfig.build.json).
import type { CellValue, CurrencyCode, NodeId } from '@livetables/contracts';
import type { BlockOutcome } from './define.js';
import type { BlockError } from './errors.js';
import { evaluateBlock } from './registry.js';

export const NODE_ID = 'node_1' as NodeId;
export const NOW = '2026-12-22T10:00:00Z';

export const empty: CellValue = { type: 'empty' };
export const num = (value: string): CellValue => ({ type: 'number', value });
export const text = (value: string): CellValue => ({ type: 'text', value });
export const bool = (value: boolean): CellValue => ({ type: 'boolean', value });
export const date = (value: string): CellValue => ({ type: 'datetime', value });
export const money = (amount: string, currency: CurrencyCode = 'USD'): CellValue => ({
  type: 'currency',
  amount,
  currency,
});
export const json = (value: Extract<CellValue, { type: 'json' }>['value']): CellValue => ({
  type: 'json',
  value,
});
export const array = (...items: CellValue[]): CellValue => ({ type: 'array', items });

export type Inputs = Readonly<Record<string, CellValue>>;

export const run = (kind: string, config: unknown, inputs: Inputs = {}): BlockOutcome =>
  evaluateBlock({ id: NODE_ID, kind, config }, inputs, { now: NOW });

/** The `value` output of a successful run; fails the test with the error otherwise. */
export const valueOf = (outcome: BlockOutcome): CellValue => {
  if (!outcome.ok) throw new Error(`expected a value, got ${JSON.stringify(outcome.error)}`);
  const value = outcome.outputs['value'];
  if (value === undefined) throw new Error('expected a value output');
  return value;
};

/** The error of a failed run; fails the test with the outputs otherwise. */
export const errorOf = (outcome: BlockOutcome): BlockError => {
  if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.outputs)}`);
  return outcome.error;
};
