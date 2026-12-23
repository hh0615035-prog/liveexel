// The state a cell shows, by the priority in docs/cell-states.md: when several apply, only the
// highest one is shown (its border, icon and name).
import type { MessageKey } from '../i18n/translate.js';

/** Every cell state, highest priority first. */
export const CELL_STATES = [
  'conflict',
  'error',
  'over-budget',
  'stale',
  'changed-in-draft',
  'live',
] as const;
export type CellState = (typeof CELL_STATES)[number];

/** The error code of a run that stopped at a limit. */
export const BUDGET_ERROR = 'BUDGET_EXCEEDED';

/** What is known about a cell, from which its state follows. */
export interface CellFacts {
  /** A draft and main both changed the cell (drafts do not exist yet). */
  readonly conflict: boolean;
  /** The error codes of the cell's last run (empty: it did not fail). */
  readonly errorCodes: readonly string[];
  /** Computed from the last good value of a failed or stale cell. */
  readonly stale: boolean;
  /** Changed in the open draft (drafts do not exist yet). */
  readonly changedInDraft: boolean;
  /** The cell has a schema. */
  readonly live: boolean;
}

/** Whether each state applies to a cell with these facts. */
const applies: Readonly<Record<CellState, (facts: CellFacts) => boolean>> = {
  conflict: (facts) => facts.conflict,
  error: (facts) => facts.errorCodes.some((code) => code !== BUDGET_ERROR),
  'over-budget': (facts) => facts.errorCodes.includes(BUDGET_ERROR),
  stale: (facts) => facts.stale,
  'changed-in-draft': (facts) => facts.changedInDraft,
  live: (facts) => facts.live,
};

/** The state the cell shows: the first that applies, by priority. Undefined: a plain cell. */
export const cellStateOf = (facts: CellFacts): CellState | undefined =>
  CELL_STATES.find((state) => applies[state](facts));

/** The name of each state, for screen readers and tooltips. */
export const CELL_STATE_LABELS: Readonly<Record<CellState, MessageKey>> = {
  conflict: 'cellState.conflict',
  error: 'cellState.error',
  'over-budget': 'cellState.overBudget',
  stale: 'cellState.stale',
  'changed-in-draft': 'cellState.changedInDraft',
  live: 'cellState.live',
};
