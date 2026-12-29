import { Table, maxCanvasZoom, minCanvasZoom } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import {
  FIT_PADDING,
  HOME,
  ZOOM_STEP,
  boundsOf,
  clampZoom,
  ensureVisible,
  fitRect,
  fitTables,
  intersects,
  panBy,
  pinchOf,
  pinchStep,
  placeTable,
  revealBox,
  tableRect,
  toCanvas,
  visibleRect,
  visibleTables,
  wheelFactor,
  zoomAt,
} from './viewport.js';

const tableAt = (id: string, x: number, y: number, width = 100, height = 50): Table =>
  Table.parse({
    id,
    name: id,
    position: { x, y },
    size: { width, height },
    columns: [],
    rows: [],
    cells: [],
  });

const close = (actual: number, expected: number) => {
  expect(actual).toBeCloseTo(expected, 9);
};

describe('zoom and pan', () => {
  it('keeps the zoom within the limits', () => {
    expect(clampZoom(1)).toBe(1);
    expect(clampZoom(1000)).toBe(maxCanvasZoom);
    expect(clampZoom(0)).toBe(minCanvasZoom);
  });

  it('maps screen points to canvas points', () => {
    expect(toCanvas({ x: 100, y: 50, zoom: 2 }, { x: 300, y: 250 })).toEqual({ x: 100, y: 100 });
    expect(toCanvas(HOME, { x: 7, y: 9 })).toEqual({ x: 7, y: 9 });
  });

  it('pans by screen pixels', () => {
    expect(panBy({ x: 1, y: 2, zoom: 3 }, 10, -5)).toEqual({ x: 11, y: -3, zoom: 3 });
  });

  it('zooms around a point, which stays under it', () => {
    const view = { x: 40, y: -20, zoom: 1.5 };
    const at = { x: 300, y: 200 };
    const zoomed = zoomAt(view, at, ZOOM_STEP);
    close(zoomed.zoom, 1.5 * ZOOM_STEP);
    const before = toCanvas(view, at);
    const after = toCanvas(zoomed, at);
    close(after.x, before.x);
    close(after.y, before.y);
  });

  it('stops zooming at the limits, still around the point', () => {
    const zoomed = zoomAt({ x: 0, y: 0, zoom: maxCanvasZoom }, { x: 100, y: 100 }, 2);
    expect(zoomed).toEqual({ x: 0, y: 0, zoom: maxCanvasZoom });
    expect(zoomAt(HOME, { x: 0, y: 0 }, 0.000001).zoom).toBe(minCanvasZoom);
  });

  it('turns wheel movement into a zoom factor: up zooms in, down out, lines count more', () => {
    expect(wheelFactor(-100, 0)).toBeGreaterThan(1);
    expect(wheelFactor(100, 0)).toBeLessThan(1);
    close(wheelFactor(100, 0) * wheelFactor(-100, 0), 1);
    expect(wheelFactor(0, 0)).toBe(1);
    close(wheelFactor(3, 1), wheelFactor(48, 0));
  });

  it('pinches: the distance change zooms, the midpoint pans', () => {
    const before = pinchOf({ x: 100, y: 100 }, { x: 200, y: 100 });
    expect(before).toEqual({ distance: 100, mid: { x: 150, y: 100 } });
    const after = pinchOf({ x: 60, y: 110 }, { x: 260, y: 110 });
    const view = pinchStep(HOME, before, after);
    close(view.zoom, 2);
    // The canvas point under the first midpoint is now under the second one.
    const anchor = toCanvas(view, after.mid);
    close(anchor.x, 150);
    close(anchor.y, 100);
    expect(pinchStep(HOME, { distance: 0, mid: { x: 0, y: 0 } }, after)).toBe(HOME);
  });
});

describe('what the view shows', () => {
  it('is the canvas rectangle under the viewport', () => {
    expect(visibleRect({ x: -200, y: 100, zoom: 2 }, { width: 800, height: 600 })).toEqual({
      x: 100,
      y: -50,
      width: 400,
      height: 300,
    });
  });

  it('overlaps only when areas overlap, not when edges touch', () => {
    const a = { x: 0, y: 0, width: 10, height: 10 };
    expect(intersects(a, { x: 5, y: 5, width: 10, height: 10 })).toBe(true);
    expect(intersects(a, { x: 10, y: 0, width: 10, height: 10 })).toBe(false);
    expect(intersects(a, { x: 0, y: 10, width: 10, height: 10 })).toBe(false);
    expect(intersects(a, { x: -10, y: 0, width: 10, height: 10 })).toBe(false);
    expect(intersects(a, { x: 0, y: -10, width: 10, height: 10 })).toBe(false);
    expect(intersects(a, { x: 2, y: 2, width: 1, height: 1 })).toBe(true);
  });

  it('renders only the tables in view, partly visible ones included', () => {
    const tables = [
      tableAt('inside', 10, 10),
      tableAt('partly', 750, 550),
      tableAt('right', 900, 0),
      tableAt('below', 0, 700),
      tableAt('left', -300, 0),
    ];
    const size = { width: 800, height: 600 };
    expect(visibleTables(tables, HOME, size).map((table) => table.id)).toEqual([
      'inside',
      'partly',
    ]);
    // Panned right by 300 px: the left table comes into view, the partly visible one leaves.
    expect(visibleTables(tables, panBy(HOME, 300, 0), size).map((table) => table.id)).toEqual([
      'inside',
      'left',
    ]);
    // Zoomed out, everything is in view.
    // Zoomed out to show x −1000…1000, y 0…1500: everything is in view.
    expect(visibleTables(tables, { x: 400, y: 0, zoom: 0.4 }, size)).toHaveLength(5);
  });
});

describe('fit-to-view and zoom-to-table', () => {
  it('finds the bounds of several rectangles', () => {
    expect(boundsOf([])).toBeUndefined();
    expect(
      boundsOf([
        { x: 10, y: 20, width: 30, height: 40 },
        { x: -5, y: 50, width: 10, height: 100 },
      ]),
    ).toEqual({ x: -5, y: 20, width: 45, height: 130 });
  });

  it('centres a rectangle, as large as fits with padding', () => {
    const size = { width: 1000, height: 600 };
    const view = fitRect({ x: 0, y: 0, width: 2000, height: 400 }, size);
    close(view.zoom, (1000 - 2 * FIT_PADDING) / 2000);
    // Its centre is the viewport's centre.
    const centre = toCanvas(view, { x: 500, y: 300 });
    close(centre.x, 1000);
    close(centre.y, 200);
  });

  it('never zooms in past 100%, nor out past the limit', () => {
    const size = { width: 1000, height: 600 };
    expect(fitRect({ x: 100, y: 100, width: 10, height: 10 }, size).zoom).toBe(1);
    expect(fitRect({ x: 0, y: 0, width: 1e9, height: 10 }, size).zoom).toBe(minCanvasZoom);
    // A viewport smaller than the padding still gives a valid view.
    expect(fitRect({ x: 0, y: 0, width: 10, height: 10 }, { width: 0, height: 0 }).zoom).toBe(
      minCanvasZoom,
    );
  });

  it('fits all the tables, or goes home when there are none', () => {
    const size = { width: 960, height: 600 };
    expect(fitTables([], size)).toBe(HOME);
    const view = fitTables(sampleWorkbook.tables, size);
    const shown = visibleRect(view, size);
    for (const table of sampleWorkbook.tables) {
      const rect = tableRect(table);
      expect(rect.x).toBeGreaterThanOrEqual(shown.x);
      expect(rect.y).toBeGreaterThanOrEqual(shown.y);
      expect(rect.x + rect.width).toBeLessThanOrEqual(shown.x + shown.width);
      expect(rect.y + rect.height).toBeLessThanOrEqual(shown.y + shown.height);
    }
  });
});

describe('ensureVisible', () => {
  const size = { width: 800, height: 600 };

  it('keeps the view when the rectangle is already all in view', () => {
    const view = { x: -100, y: 0, zoom: 1 };
    expect(ensureVisible(view, { x: 100, y: 0, width: 800, height: 600 }, size)).toBe(view);
  });

  it('otherwise centres the rectangle, keeping the zoom', () => {
    const view = { x: 0, y: 0, zoom: 0.5 };
    // At 50% the view shows 1600 × 1200 canvas units. Centre (2100, 250) goes to the middle of
    // the viewport (400, 300).
    expect(ensureVisible(view, { x: 2000, y: 200, width: 200, height: 100 }, size)).toEqual({
      zoom: 0.5,
      x: 400 - 2100 * 0.5,
      y: 300 - 250 * 0.5,
    });
    // Partly in view is not enough.
    expect(ensureVisible(HOME, { x: 700, y: 0, width: 200, height: 100 }, size)).not.toBe(HOME);
    expect(ensureVisible(HOME, { x: 0, y: 550, width: 100, height: 100 }, size)).not.toBe(HOME);
  });
});

describe('revealBox', () => {
  const size = { width: 400, height: 300 };
  const view = { x: 10, y: 20, zoom: 2 };
  const at = (x: number, y: number, width = 80, height = 30) => ({ x, y, width, height });

  it('keeps the view when the control is visible', () => {
    expect(revealBox(view, at(0, 0), size)).toBe(view);
    expect(revealBox(view, at(320, 270), size)).toBe(view);
  });

  it.each([
    ['right', at(390, 100), { x: 10 - 78, y: 20 }],
    ['left', at(-50, 100), { x: 10 + 58, y: 20 }],
    ['bottom', at(100, 290), { x: 10, y: 20 - 28 }],
    ['top and left', at(-10, -40), { x: 10 + 18, y: 20 + 48 }],
  ])('pans just enough to show a control cut off at the %s, at the same zoom', (_, box, to) => {
    expect(revealBox(view, box, size)).toEqual({ ...to, zoom: 2 });
  });

  it('shows the near edge of a control larger than the view, and leaves one that covers it', () => {
    expect(revealBox(view, at(100, 0, 900), size)).toEqual({ x: 10 - 92, y: 20, zoom: 2 });
    expect(revealBox(view, at(-700, 0, 900), size)).toEqual({ x: 10 + 192, y: 20, zoom: 2 });
    expect(revealBox(view, at(-100, 0, 900), size)).toBe(view);
  });
});

describe('placeTable', () => {
  const size = { width: 800, height: 600 };
  const tableSize = { width: 200, height: 100 };

  it('centres a new table in the view, on whole units', () => {
    expect(placeTable([], HOME, size, tableSize)).toEqual({ x: 300, y: 250 });
    expect(placeTable([], { x: 0.5, y: 0, zoom: 2 }, size, tableSize)).toEqual({ x: 100, y: 100 });
  });

  it('moves past tables already at that spot', () => {
    const taken = [tableAt('a', 300, 250), tableAt('b', 332, 282)];
    expect(placeTable(taken, HOME, size, tableSize)).toEqual({ x: 364, y: 314 });
  });
});
