// ifEmpty (the only block that sees Empty inputs) and clock (an input block fed by the caller).
import { ClockConfig, IfEmptyConfig, UtcDateTime } from '@livetables/contracts';
import { defineBlock, input, valueOutput } from './define.js';
import { invalidValue } from './errors.js';

export const ifEmptyBlock = defineBlock({
  kind: 'ifEmpty',
  configSchema: IfEmptyConfig,
  acceptsEmpty: true,
  inputs: () => [
    { key: 'value', types: 'any' },
    { key: 'fallback', types: 'any' },
  ],
  outputs: () => [{ key: 'value', types: 'any' }],
  evaluate: (_config, inputs) => {
    const value = input(inputs, 'value');
    return valueOutput(value.type === 'empty' ? input(inputs, 'fallback') : value);
  },
});

/**
 * The current time, exactly as the caller passed it in the evaluation context. The system clock
 * is never read, so the same inputs always give the same outputs.
 */
export const clockBlock = defineBlock({
  kind: 'clock',
  configSchema: ClockConfig,
  inputs: () => [],
  outputs: () => [{ key: 'value', types: ['datetime'] }],
  evaluate: (_config, _inputs, context) =>
    UtcDateTime.safeParse(context.now).success
      ? valueOutput({ type: 'datetime', value: context.now })
      : invalidValue(context, 'value', 'invalidClock'),
});
