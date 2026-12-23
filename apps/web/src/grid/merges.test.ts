import { describe, expect, it } from 'vitest';
import {
  coverMerges,
  crossesFreeze,
  isCovered,
  mergeAt,
  snapToAnchor,
  stepFrom,
} from './merges.js';

// A 6 × 6 grid with two merges: rows 1–2 × columns 1–3, and rows 4–5 × column 0.
const bounds = { rows: 6, cols: 6 };
const wide = { top: 1, left: 1, bottom: 2, right: 3 };
const tall = { top: 4, left: 0, bottom: 5, right: 0 };
const merges = [wide, tall];

describe('mergeAt, isCovered and snapToAnchor', () => {
  it('find the merge of a position; only non-anchor cells are covered', () => {
    expect(mergeAt(merges, 2, 3)).toBe(wide);
    expect(mergeAt(merges, 0, 1)).toBeUndefined();
    expect(isCovered(merges, 1, 1)).toBe(false);
    expect(isCovered(merges, 1, 2)).toBe(true);
    expect(isCovered(merges, 2, 1)).toBe(true);
    expect(isCovered(merges, 3, 3)).toBe(false);
    expect(snapToAnchor(merges, { row: 2, col: 3 })).toEqual({ row: 1, col: 1 });
    expect(snapToAnchor(merges, { row: 3, col: 3 })).toEqual({ row: 3, col: 3 });
  });
});

describe('stepFrom', () => {
  it.each([
    ['right out of a merge', { row: 1, col: 1 }, { row: 0, col: 1 }, { row: 1, col: 4 }],
    ['left out of a merge', { row: 1, col: 1 }, { row: 0, col: -1 }, { row: 1, col: 0 }],
    ['down out of a merge', { row: 1, col: 1 }, { row: 1, col: 0 }, { row: 3, col: 1 }],
    ['up out of a merge', { row: 1, col: 1 }, { row: -1, col: 0 }, { row: 0, col: 1 }],
    ['into a merge, onto its anchor', { row: 0, col: 2 }, { row: 1, col: 0 }, { row: 1, col: 1 }],
    ['from the right into a merge', { row: 2, col: 4 }, { row: 0, col: -1 }, { row: 1, col: 1 }],
    ['plainly', { row: 0, col: 0 }, { row: 0, col: 1 }, { row: 0, col: 1 }],
    ['against the edge', { row: 0, col: 5 }, { row: 0, col: 1 }, { row: 0, col: 5 }],
    ['out of a merge at the edge', { row: 4, col: 0 }, { row: 1, col: 0 }, { row: 4, col: 0 }],
    ['from a covered cell at the edge', { row: 5, col: 0 }, { row: 1, col: 0 }, { row: 4, col: 0 }],
    ['from a covered cell', { row: 2, col: 3 }, { row: 0, col: 1 }, { row: 2, col: 4 }],
  ])('moves %s', (_case, from, step, to) => {
    expect(stepFrom(merges, from, step, bounds)).toEqual(to);
  });
});

describe('coverMerges', () => {
  it('grows a range to whole merges, again when growing touches another', () => {
    expect(coverMerges({ top: 2, left: 3, bottom: 2, right: 3 }, merges)).toEqual(wide);
    expect(coverMerges({ top: 0, left: 0, bottom: 1, right: 1 }, merges)).toEqual({
      top: 0,
      left: 0,
      bottom: 2,
      right: 3,
    });
    // Column 0 rows 0–2, then rows 2–3 columns 1–2: growing to the first merge reaches the
    // second, which comes earlier in the list, so it takes another pass.
    const chain = [
      { top: 2, left: 1, bottom: 3, right: 2 },
      { top: 0, left: 0, bottom: 2, right: 0 },
    ];
    expect(coverMerges({ top: 0, left: 0, bottom: 0, right: 1 }, chain)).toEqual({
      top: 0,
      left: 0,
      bottom: 3,
      right: 2,
    });
    expect(coverMerges({ top: 3, left: 0, bottom: 4, right: 1 }, merges)).toEqual({
      top: 3,
      left: 0,
      bottom: 5,
      right: 1,
    });
    const chained = [
      { top: 0, left: 0, bottom: 1, right: 0 },
      { top: 1, left: 1, bottom: 2, right: 1 },
    ];
    expect(coverMerges({ top: 0, left: 0, bottom: 0, right: 1 }, chained)).toEqual({
      top: 0,
      left: 0,
      bottom: 2,
      right: 1,
    });
  });

  it('leaves a range that touches no merge alone', () => {
    const range = { top: 0, left: 4, bottom: 3, right: 5 };
    expect(coverMerges(range, merges)).toBe(range);
  });
});

describe('crossesFreeze', () => {
  it('is true only when part of the range is frozen and part is not', () => {
    expect(crossesFreeze(wide, 2, 0)).toBe(true);
    expect(crossesFreeze(wide, 1, 0)).toBe(false);
    expect(crossesFreeze(wide, 3, 0)).toBe(false);
    expect(crossesFreeze(wide, 0, 2)).toBe(true);
    expect(crossesFreeze(wide, 0, 4)).toBe(false);
    expect(crossesFreeze(wide, 0, 1)).toBe(false);
  });
});
