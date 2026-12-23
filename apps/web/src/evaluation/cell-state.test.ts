import { describe, expect, it } from 'vitest';
import { MESSAGES } from '../i18n/translate.js';
import { CELL_STATES, CELL_STATE_LABELS, cellStateOf, type CellFacts } from './cell-state.js';

const PLAIN: CellFacts = {
  conflict: false,
  errorCodes: [],
  stale: false,
  changedInDraft: false,
  live: false,
};
const ALL: CellFacts = {
  conflict: true,
  errorCodes: ['DivisionByZero', 'BUDGET_EXCEEDED'],
  stale: true,
  changedInDraft: true,
  live: true,
};

describe('cell states', () => {
  it('ranks the states as docs/cell-states.md does', () => {
    expect(CELL_STATES).toEqual([
      'conflict',
      'error',
      'over-budget',
      'stale',
      'changed-in-draft',
      'live',
    ]);
  });

  it.each([
    ['a plain cell', PLAIN, undefined],
    ['a live cell', { ...PLAIN, live: true }, 'live'],
    [
      'changed in a draft over live',
      { ...PLAIN, live: true, changedInDraft: true },
      'changed-in-draft',
    ],
    ['stale over changed in a draft', { ...ALL, conflict: false, errorCodes: [] }, 'stale'],
    [
      'over budget over stale',
      { ...ALL, conflict: false, errorCodes: ['BUDGET_EXCEEDED'] },
      'over-budget',
    ],
    ['an error over over-budget', { ...ALL, conflict: false }, 'error'],
    [
      'any other code is an error',
      { ...PLAIN, live: true, errorCodes: ['BrokenReference'] },
      'error',
    ],
    ['a conflict over everything', ALL, 'conflict'],
  ] as const)('%s', (_name, facts, state) => {
    expect(cellStateOf(facts)).toBe(state);
  });

  it('names every state in every language', () => {
    for (const state of CELL_STATES) {
      for (const messages of Object.values(MESSAGES)) {
        expect(messages[CELL_STATE_LABELS[state]].length).toBeGreaterThan(0);
      }
    }
  });
});
