// Merged cells in the grid, by position (0-based rows and columns), as pure functions. A merge's
// top-left cell (the anchor) shows the value and spans the rest, which are covered: never
// rendered, selected or edited on their own.
import { clampPosition, type Bounds, type Position, type Range } from './selection.js';

/** The merge a position is in, if any. */
export const mergeAt = (merges: readonly Range[], row: number, col: number): Range | undefined =>
  merges.find(
    (merge) => row >= merge.top && row <= merge.bottom && col >= merge.left && col <= merge.right,
  );

/** Whether a position is hidden under a merge's anchor. */
export const isCovered = (merges: readonly Range[], row: number, col: number): boolean => {
  const merge = mergeAt(merges, row, col);
  return merge !== undefined && (merge.top !== row || merge.left !== col);
};

/** The anchor of the merge a position is in, or the position itself. */
export const snapToAnchor = (merges: readonly Range[], position: Position): Position => {
  const merge = mergeAt(merges, position.row, position.col);
  return merge === undefined ? position : { row: merge.top, col: merge.left };
};

/**
 * The position one step away, leaving the merge the position is in by its far side: moving
 * right from a merge three columns wide lands in the column after it. Snaps to the anchor of a
 * merge it lands in, and stays inside the grid (from a covered cell, that is its anchor).
 */
export const stepFrom = (
  merges: readonly Range[],
  position: Position,
  step: Position,
  bounds: Bounds,
): Position => {
  const merge = mergeAt(merges, position.row, position.col);
  const from =
    merge === undefined
      ? position
      : {
          row: step.row > 0 ? merge.bottom : step.row < 0 ? merge.top : position.row,
          col: step.col > 0 ? merge.right : step.col < 0 ? merge.left : position.col,
        };
  // At the grid's edge the step is clamped back into the merge, so it lands on its anchor.
  return snapToAnchor(
    merges,
    clampPosition({ row: from.row + step.row, col: from.col + step.col }, bounds),
  );
};

/** A range grown until every merge it touches is wholly inside it. */
export const coverMerges = (range: Range, merges: readonly Range[]): Range => {
  let current = range;
  for (let changed = true; changed;) {
    changed = false;
    for (const merge of merges) {
      const touches =
        merge.top <= current.bottom &&
        merge.bottom >= current.top &&
        merge.left <= current.right &&
        merge.right >= current.left;
      if (!touches) continue;
      const grown: Range = {
        top: Math.min(current.top, merge.top),
        left: Math.min(current.left, merge.left),
        bottom: Math.max(current.bottom, merge.bottom),
        right: Math.max(current.right, merge.right),
      };
      if (
        grown.top !== current.top ||
        grown.left !== current.left ||
        grown.bottom !== current.bottom ||
        grown.right !== current.right
      ) {
        current = grown;
        changed = true;
      }
    }
  }
  return current;
};

/** Whether a range crosses a freeze line (some of it frozen, some not). */
export const crossesFreeze = (range: Range, frozenRows: number, frozenColumns: number): boolean =>
  (range.top < frozenRows && range.bottom >= frozenRows) ||
  (range.left < frozenColumns && range.right >= frozenColumns);
