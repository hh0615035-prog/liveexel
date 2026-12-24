import { NodeId } from '@livetables/contracts';
import type { BudgetLimit, CellError } from '@livetables/engine';
import { describe, expect, it } from 'vitest';
import { translate, type MessageKey } from '../i18n/translate.js';
import { LIMIT_TEXT, runErrorText } from './run-text.js';

const t = (key: MessageKey, params?: Record<string, string | number>) =>
  translate('en', key, params);
const LOOP = NodeId.parse('loop');
const INNER = NodeId.parse('inner');

describe('a run error in words', () => {
  it.each<[BudgetLimit, string]>([
    ['steps', 'The step limit was hit'],
    ['depth', 'depth'],
    ['millis', 'time'],
    ['repeatIterations', 'round'],
  ])('says the %s limit was hit, with what was needed and what is allowed', (limit, words) => {
    const error: CellError = { code: 'BUDGET_EXCEEDED', limit, max: 10, used: 11, scope: [] };
    const text = runErrorText(error, t);
    expect(text).toBe(t(LIMIT_TEXT[limit], { max: 10, used: 11 }));
    expect(text).toContain(words);
    expect(text).toContain('10');
    expect(text).toContain('11');
  });

  it('has its own words for every limit', () => {
    expect(new Set(Object.values(LIMIT_TEXT)).size).toBe(4);
  });

  it('names the block a budget error stopped at, and the round it was in', () => {
    const error: CellError = {
      code: 'BUDGET_EXCEEDED',
      limit: 'repeatIterations',
      max: 3,
      used: 4,
      nodeId: INNER,
      scope: [{ nodeId: LOOP, iteration: 2 }],
    };
    expect(runErrorText(error, t)).toBe(
      [
        t('schema.debug.limit.repeatIterations', { max: 3, used: 4 }),
        t('schema.debug.atBlock', { node: 'inner' }),
        t('schema.debug.inIteration', { node: 'loop', iteration: 3 }),
      ].join(' '),
    );
  });

  it('names the blocks of a loop in order', () => {
    const error: CellError = { code: 'CycleDetected', cycle: [LOOP, INNER, LOOP], scope: [] };
    expect(runErrorText(error, t)).toBe(t('schema.debug.cycle', { path: 'loop → inner → loop' }));
  });

  it('uses the cell error message for other errors, with their block', () => {
    const error: CellError = { code: 'UnsupportedNode', nodeId: INNER, kind: 'mystery', scope: [] };
    expect(runErrorText(error, t)).toBe(
      `${t('cellError.UnsupportedNode')} ${t('schema.debug.atBlock', { node: 'inner' })}`,
    );
    expect(runErrorText({ code: 'InternalError', scope: [] }, t)).toBe(
      t('cellError.InternalError'),
    );
  });
});
