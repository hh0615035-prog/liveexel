// A run's errors in words. A budget error says which limit was hit, how much the run needed and
// how much is allowed; other errors name their block, and the repeat iteration they happened in.
import type { BudgetLimit, CellError } from '@livetables/engine';
import { errorMessageKey } from '../evaluation/view.js';
import type { MessageKey, Translate } from '../i18n/translate.js';

export const LIMIT_TEXT: Readonly<Record<BudgetLimit, MessageKey>> = {
  steps: 'schema.debug.limit.steps',
  depth: 'schema.debug.limit.depth',
  millis: 'schema.debug.limit.millis',
  repeatIterations: 'schema.debug.limit.repeatIterations',
};

const where = (error: CellError, t: Translate): string[] => {
  const parts: string[] = [];
  if ('nodeId' in error && error.nodeId !== undefined) {
    parts.push(t('schema.debug.atBlock', { node: error.nodeId }));
  }
  const frame = 'scope' in error ? error.scope[0] : undefined;
  if (frame !== undefined) {
    parts.push(
      t('schema.debug.inIteration', { node: frame.nodeId, iteration: frame.iteration + 1 }),
    );
  }
  return parts;
};

export const runErrorText = (error: CellError, t: Translate): string => {
  const main =
    error.code === 'BUDGET_EXCEEDED'
      ? t(LIMIT_TEXT[error.limit], { max: error.max, used: error.used })
      : error.code === 'CycleDetected'
        ? t('schema.debug.cycle', { path: error.cycle.join(' → ') })
        : t(errorMessageKey(error.code));
  return [main, ...where(error, t)].join(' ');
};
