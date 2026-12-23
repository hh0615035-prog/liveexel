import { describe, expect, it } from 'vitest';
import {
  clampPosition,
  clampSelection,
  enterTarget,
  inRange,
  isEmpty,
  isSingleCell,
  moveSelection,
  rangeOf,
  rangePositions,
  selectCell,
  tabTarget,
} from './selection.js';

const bounds = { rows: 5, cols: 3 };
const at = (row: number, col: number) => ({ row, col });

describe('selection', () => {
  it('knows an empty grid', () => {
    expect(isEmpty({ rows: 0, cols: 3 })).toBe(true);
    expect(isEmpty({ rows: 3, cols: 0 })).toBe(true);
    expect(isEmpty(bounds)).toBe(false);
  });

  it('keeps positions inside the grid', () => {
    expect(clampPosition(at(-1, 7), bounds)).toEqual(at(0, 2));
    expect(clampPosition(at(9, -3), bounds)).toEqual(at(4, 0));
    expect(clampSelection({ anchor: at(9, 9), active: at(1, 1) }, bounds)).toEqual({
      anchor: at(4, 2),
      active: at(1, 1),
    });
  });

  it('turns anchor and active cell into a range, whichever way it was drawn', () => {
    const range = { top: 1, left: 0, bottom: 3, right: 2 };
    expect(rangeOf({ anchor: at(1, 0), active: at(3, 2) })).toEqual(range);
    expect(rangeOf({ anchor: at(3, 2), active: at(1, 0) })).toEqual(range);
    expect(inRange(range, 2, 1)).toBe(true);
    expect(inRange(range, 0, 1)).toBe(false);
    expect(inRange(range, 2, 3)).toBe(false);
  });

  it('moves one cell, stopping at the edges', () => {
    expect(moveSelection(selectCell(at(0, 0)), at(1, 0), false, bounds)).toEqual(
      selectCell(at(1, 0)),
    );
    expect(moveSelection(selectCell(at(0, 0)), at(-1, 0), false, bounds)).toEqual(
      selectCell(at(0, 0)),
    );
    expect(moveSelection(selectCell(at(4, 2)), at(0, 1), false, bounds)).toEqual(
      selectCell(at(4, 2)),
    );
  });

  it('extends from the anchor with Shift, and shrinks back', () => {
    const grown = moveSelection(selectCell(at(1, 1)), at(1, 0), true, bounds);
    expect(grown).toEqual({ anchor: at(1, 1), active: at(2, 1) });
    const wider = moveSelection(grown, at(0, 1), true, bounds);
    expect(rangeOf(wider)).toEqual({ top: 1, left: 1, bottom: 2, right: 2 });
    expect(
      moveSelection(moveSelection(wider, at(-1, 0), true, bounds), at(0, -1), true, bounds),
    ).toEqual(selectCell(at(1, 1)));
    expect(isSingleCell(wider)).toBe(false);
    expect(isSingleCell(selectCell(at(1, 1)))).toBe(true);
  });

  it('Tab moves along the row and stops at its ends, so focus can leave the grid', () => {
    expect(tabTarget(at(1, 0), false, bounds)).toEqual(at(1, 1));
    expect(tabTarget(at(1, 2), false, bounds)).toBeUndefined();
    expect(tabTarget(at(1, 1), true, bounds)).toEqual(at(1, 0));
    expect(tabTarget(at(1, 0), true, bounds)).toBeUndefined();
  });

  it('Enter moves down (Shift+Enter up), stopping at the edges', () => {
    expect(enterTarget(at(1, 1), false, bounds)).toEqual(at(2, 1));
    expect(enterTarget(at(4, 1), false, bounds)).toEqual(at(4, 1));
    expect(enterTarget(at(1, 1), true, bounds)).toEqual(at(0, 1));
    expect(enterTarget(at(0, 1), true, bounds)).toEqual(at(0, 1));
  });

  it('lists the cells of a range row by row', () => {
    expect([...rangePositions({ top: 1, left: 0, bottom: 2, right: 1 })]).toEqual([
      at(1, 0),
      at(1, 1),
      at(2, 0),
      at(2, 1),
    ]);
  });
});
