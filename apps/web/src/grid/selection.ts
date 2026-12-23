// Cell positions and range selection in the grid, as pure functions (0-based row and column).

export interface Position {
  readonly row: number;
  readonly col: number;
}

/** A rectangle from `anchor` (where it started) to `active` (the cell with focus). */
export interface Selection {
  readonly anchor: Position;
  readonly active: Position;
}

export interface Bounds {
  readonly rows: number;
  readonly cols: number;
}

/** Inclusive rectangle of cells. */
export interface Range {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

const clamp = (value: number, max: number): number => Math.min(Math.max(value, 0), max);

export const isEmpty = (bounds: Bounds): boolean => bounds.rows === 0 || bounds.cols === 0;

/** The nearest position inside the grid (the grid must not be empty). */
export const clampPosition = (position: Position, bounds: Bounds): Position => ({
  row: clamp(position.row, bounds.rows - 1),
  col: clamp(position.col, bounds.cols - 1),
});

/** One cell selected. */
export const selectCell = (position: Position): Selection => ({
  anchor: position,
  active: position,
});

/** Keeps a selection inside the grid after rows or columns went away. */
export const clampSelection = (selection: Selection, bounds: Bounds): Selection => ({
  anchor: clampPosition(selection.anchor, bounds),
  active: clampPosition(selection.active, bounds),
});

export const rangeOf = ({ anchor, active }: Selection): Range => ({
  top: Math.min(anchor.row, active.row),
  left: Math.min(anchor.col, active.col),
  bottom: Math.max(anchor.row, active.row),
  right: Math.max(anchor.col, active.col),
});

export const inRange = (range: Range, row: number, col: number): boolean =>
  row >= range.top && row <= range.bottom && col >= range.left && col <= range.right;

export const isSingleCell = (selection: Selection): boolean =>
  selection.anchor.row === selection.active.row && selection.anchor.col === selection.active.col;

/**
 * Moves the active cell by a step, staying inside the grid. With `extend` the anchor stays put
 * and the range grows or shrinks (Shift+arrow); without it one cell is selected.
 */
export const moveSelection = (
  selection: Selection,
  step: Position,
  extend: boolean,
  bounds: Bounds,
): Selection => {
  const active = clampPosition(
    { row: selection.active.row + step.row, col: selection.active.col + step.col },
    bounds,
  );
  return extend ? { anchor: selection.anchor, active } : selectCell(active);
};

/**
 * The cell Tab (or Shift+Tab with `back`) moves to: the next cell in the row. At the end of the
 * row there is none, so focus can leave the grid as Tab normally does.
 */
export const tabTarget = (
  position: Position,
  back: boolean,
  bounds: Bounds,
): Position | undefined => {
  const col = position.col + (back ? -1 : 1);
  return col < 0 || col >= bounds.cols ? undefined : { row: position.row, col };
};

/** The cell Enter (or Shift+Enter with `back`) moves to: the one below (above), if any. */
export const enterTarget = (position: Position, back: boolean, bounds: Bounds): Position =>
  clampPosition({ row: position.row + (back ? -1 : 1), col: position.col }, bounds);

/** The selection's cells, row by row. */
export const rangePositions = function* (range: Range): Generator<Position> {
  for (let row = range.top; row <= range.bottom; row += 1) {
    for (let col = range.left; col <= range.right; col += 1) yield { row, col };
  }
};
