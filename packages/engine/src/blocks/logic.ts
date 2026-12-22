// Logic blocks: if/else, and, or, not, comparisons; and switch.
import { LogicConfig, SwitchConfig, type CellValue, type ValueKind } from '@livetables/contracts';
import { defineBlock, input, valueOutput, type BlockContext, type PortSpec } from './define.js';
import { numericOf } from './numbers.js';
import { ORDERED_KINDS, compareOrdered, requireSameType, sameValue } from './values.js';

const BOOLEAN: readonly ValueKind[] = ['boolean'];

const booleanOf = (value: CellValue): boolean => value.type === 'boolean' && value.value;

const booleanValue = (value: boolean): CellValue => ({ type: 'boolean', value });

/** Rejects numbers beyond the range before they are compared (they would compare as equal). */
const checkNumericRange = (context: BlockContext, value: CellValue, port: string): void => {
  if (value.type === 'number' || value.type === 'currency') numericOf(context, port, value);
};

const ORDER_TESTS = {
  lt: (order: number) => order < 0,
  lte: (order: number) => order <= 0,
  gt: (order: number) => order > 0,
  gte: (order: number) => order >= 0,
} as const;

export const logicBlock = defineBlock({
  kind: 'logic',
  configSchema: LogicConfig,
  inputs: ({ op }): readonly PortSpec[] => {
    switch (op) {
      case 'and':
      case 'or':
        return [
          { key: 'left', types: BOOLEAN },
          { key: 'right', types: BOOLEAN },
        ];
      case 'not':
        return [{ key: 'value', types: BOOLEAN }];
      case 'if':
        return [
          { key: 'condition', types: BOOLEAN },
          { key: 'then', types: 'any' },
          { key: 'else', types: 'any' },
        ];
      case 'eq':
      case 'neq':
        return [
          { key: 'left', types: 'any' },
          { key: 'right', types: 'any' },
        ];
      case 'lt':
      case 'lte':
      case 'gt':
      case 'gte':
        return [
          { key: 'left', types: ORDERED_KINDS },
          { key: 'right', types: ORDERED_KINDS },
        ];
    }
  },
  outputs: ({ op }) => [{ key: 'value', types: op === 'if' ? 'any' : BOOLEAN }],
  evaluate: ({ op }, inputs, context) => {
    switch (op) {
      case 'and':
        return valueOutput(
          booleanValue(booleanOf(input(inputs, 'left')) && booleanOf(input(inputs, 'right'))),
        );
      case 'or':
        return valueOutput(
          booleanValue(booleanOf(input(inputs, 'left')) || booleanOf(input(inputs, 'right'))),
        );
      case 'not':
        return valueOutput(booleanValue(!booleanOf(input(inputs, 'value'))));
      case 'if':
        return valueOutput(
          booleanOf(input(inputs, 'condition')) ? input(inputs, 'then') : input(inputs, 'else'),
        );
      case 'eq':
      case 'neq':
      case 'lt':
      case 'lte':
      case 'gt':
      case 'gte': {
        const left = input(inputs, 'left');
        const right = input(inputs, 'right');
        requireSameType(context, left, right, 'right');
        checkNumericRange(context, left, 'left');
        checkNumericRange(context, right, 'right');
        if (op === 'eq' || op === 'neq') {
          return valueOutput(booleanValue(sameValue(left, right) === (op === 'eq')));
        }
        return valueOutput(booleanValue(ORDER_TESTS[op](compareOrdered(left, right))));
      }
    }
  },
});

/** Port key of case `index` of a switch block. */
export const switchCasePort = (index: number): string => `case${String(index)}`;

export const switchBlock = defineBlock({
  kind: 'switch',
  configSchema: SwitchConfig,
  inputs: ({ cases }) => [
    { key: 'value', types: 'any' },
    ...cases.map((_, index): PortSpec => ({ key: switchCasePort(index), types: 'any' })),
    { key: 'default', types: 'any' },
  ],
  outputs: () => [{ key: 'value', types: 'any' }],
  evaluate: ({ cases }, inputs) => {
    const value = input(inputs, 'value');
    // A case of another type simply does not match (no conversion, and no error).
    const match = cases.findIndex((candidate) => sameValue(candidate, value));
    return valueOutput(input(inputs, match === -1 ? 'default' : switchCasePort(match)));
  },
});
