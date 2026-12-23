// The icon of each cell state (docs/cell-states.md). Decorative (aria-hidden): the cell says the
// state's name in text.
import type { CellState } from '../evaluation/cell-state.js';

const iconProps = {
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
} as const;

const PATHS: Readonly<Record<CellState, string>> = {
  // Two crossing arrows.
  conflict: 'M2.5 4.5h7l-2-2M2.5 4.5l2 2M13.5 11.5h-7l2 2M13.5 11.5l-2-2M10 4.5l-4 7',
  // A circle with "!".
  error: 'M8 1.75a6.25 6.25 0 1 0 0 12.5a6.25 6.25 0 1 0 0-12.5M8 4.75v4M8 11.25v0.01',
  // An hourglass.
  'over-budget': 'M4 2h8M4 14h8M5 2c0 3.5 6 4.5 6 6s-6 2.5-6 6M11 2c0 3.5-6 4.5-6 6s6 2.5 6 6',
  // A clock.
  stale: 'M8 1.75a6.25 6.25 0 1 0 0 12.5a6.25 6.25 0 1 0 0-12.5M8 4.5V8l2.5 1.5',
  // A pencil.
  'changed-in-draft': 'M10.5 2.5l3 3L6 13H3v-3zM9 4l3 3',
  // A lightning bolt.
  live: 'M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z',
};

export function StateIcon({ state }: { readonly state: CellState }) {
  return (
    <svg {...iconProps} className="grid__state-icon">
      <path d={PATHS[state]} />
    </svg>
  );
}
