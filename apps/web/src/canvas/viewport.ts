// The canvas view as pure functions: where the canvas is panned to and how far it is zoomed, and
// what that shows. A canvas point p appears on screen at p × zoom + (x, y), in CSS pixels from
// the top-left corner of the canvas viewport.
import { maxCanvasZoom, minCanvasZoom, type Table } from '@livetables/contracts';

export interface Viewport {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Rect extends Point, Size {}

export const HOME: Viewport = { x: 0, y: 0, zoom: 1 };

/** Zoom change of one zoom-in or zoom-out step (buttons and keys). */
export const ZOOM_STEP = 1.25;
/** Zoom change per pixel of wheel movement (exponential, so in and out feel the same). */
export const WHEEL_ZOOM_SPEED = 0.002;
/** Pixels in one wheel "line", for wheels that report lines instead of pixels. */
const WHEEL_LINE_PX = 16;
/** Space kept around what fit-to-view and zoom-to-table show, in screen px. */
export const FIT_PADDING = 32;
/** Fitting never zooms in past 100%: small tables stay at their real size. */
const FIT_MAX_ZOOM = 1;

export const clampZoom = (zoom: number): number =>
  Math.min(Math.max(zoom, minCanvasZoom), maxCanvasZoom);

export const toCanvas = (view: Viewport, point: Point): Point => ({
  x: (point.x - view.x) / view.zoom,
  y: (point.y - view.y) / view.zoom,
});

export const panBy = (view: Viewport, dx: number, dy: number): Viewport => ({
  ...view,
  x: view.x + dx,
  y: view.y + dy,
});

/** Zooms by `factor`, keeping the canvas point under the screen point `at` where it is. */
export const zoomAt = (view: Viewport, at: Point, factor: number): Viewport => {
  const zoom = clampZoom(view.zoom * factor);
  const anchor = toCanvas(view, at);
  return { zoom, x: at.x - anchor.x * zoom, y: at.y - anchor.y * zoom };
};

/** The zoom factor of one wheel event (`deltaMode` 1 counts lines, 0 pixels). */
export const wheelFactor = (deltaY: number, deltaMode: number): number =>
  Math.exp(-deltaY * (deltaMode === 1 ? WHEEL_LINE_PX : 1) * WHEEL_ZOOM_SPEED);

/** The part of the canvas the viewport shows. */
export const visibleRect = (view: Viewport, size: Size): Rect => ({
  x: -view.x / view.zoom,
  y: -view.y / view.zoom,
  width: size.width / view.zoom,
  height: size.height / view.zoom,
});

/** Whether two rectangles overlap (touching edges do not count). */
export const intersects = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export const tableRect = (table: Pick<Table, 'position' | 'size'>): Rect => ({
  ...table.position,
  ...table.size,
});

/** The smallest rectangle around all of `rects`; undefined for none. */
export const boundsOf = (rects: readonly Rect[]): Rect | undefined => {
  if (rects.length === 0) return undefined;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
};

/**
 * The view that shows all of `rect`, centred, with `FIT_PADDING` around it: as large as fits,
 * but never above 100% (or below the smallest zoom, when it does not fit at all).
 */
export const fitRect = (rect: Rect, size: Size): Viewport => {
  const room = {
    width: Math.max(size.width - 2 * FIT_PADDING, 1),
    height: Math.max(size.height - 2 * FIT_PADDING, 1),
  };
  const zoom = clampZoom(
    Math.min(room.width / rect.width, room.height / rect.height, FIT_MAX_ZOOM),
  );
  return {
    zoom,
    x: size.width / 2 - (rect.x + rect.width / 2) * zoom,
    y: size.height / 2 - (rect.y + rect.height / 2) * zoom,
  };
};

/** Fit-to-view: all tables; the home view when there are none. */
export const fitTables = (tables: readonly Table[], size: Size): Viewport => {
  const bounds = boundsOf(tables.map(tableRect));
  return bounds === undefined ? HOME : fitRect(bounds, size);
};

/** Space kept around a control that `revealBox` brings into view, in screen px. */
export const REVEAL_PADDING = 8;

/** How far to move `start`…`end` into `0`…`limit`; 0 when it is inside, or covers all of it. */
const nearestShift = (start: number, end: number, limit: number): number => {
  const before = start < 0;
  if (before === end > limit) return 0;
  const fits = end - start + 2 * REVEAL_PADDING <= limit;
  return before === fits ? REVEAL_PADDING - start : limit - REVEAL_PADDING - end;
};

/**
 * The view panned just enough to show `box` (a control inside the canvas, in screen px from the
 * viewport's top-left corner); the same view when it is visible already.
 */
export const revealBox = (view: Viewport, box: Rect, size: Size): Viewport => {
  const dx = nearestShift(box.x, box.x + box.width, size.width);
  const dy = nearestShift(box.y, box.y + box.height, size.height);
  return dx === 0 && dy === 0 ? view : panBy(view, dx, dy);
};

/** The tables the viewport shows (any part of them); the others are not rendered. */
export const visibleTables = (
  tables: readonly Table[],
  view: Viewport,
  size: Size,
): readonly Table[] => {
  const shown = visibleRect(view, size);
  return tables.filter((table) => intersects(tableRect(table), shown));
};

/**
 * Where a new table goes: centred in the view, on whole canvas units, nudged down and right
 * past any table already at exactly that spot (so repeated adds do not stack invisibly).
 */
export const placeTable = (
  tables: readonly Table[],
  view: Viewport,
  size: Size,
  tableSize: Size,
): Point => {
  const shown = visibleRect(view, size);
  const step = FIT_PADDING;
  let x = Math.round(shown.x + (shown.width - tableSize.width) / 2);
  let y = Math.round(shown.y + (shown.height - tableSize.height) / 2);
  while (tables.some((table) => table.position.x === x && table.position.y === y)) {
    x += step;
    y += step;
  }
  return { x, y };
};

/**
 * The view, unchanged when it shows all of `rect`; otherwise panned (same zoom) so that `rect`'s
 * centre is in the middle of the viewport.
 */
export const ensureVisible = (view: Viewport, rect: Rect, size: Size): Viewport => {
  const shown = visibleRect(view, size);
  const inside =
    rect.x >= shown.x &&
    rect.y >= shown.y &&
    rect.x + rect.width <= shown.x + shown.width &&
    rect.y + rect.height <= shown.y + shown.height;
  if (inside) return view;
  return {
    zoom: view.zoom,
    x: size.width / 2 - (rect.x + rect.width / 2) * view.zoom,
    y: size.height / 2 - (rect.y + rect.height / 2) * view.zoom,
  };
};

/** The distance and midpoint of two pointers (for pinch zoom). */
export const pinchOf = (
  a: Point,
  b: Point,
): { readonly distance: number; readonly mid: Point } => ({
  distance: Math.hypot(a.x - b.x, a.y - b.y),
  mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
});

/** A pinch step: zoom by the change of distance around the new midpoint, and pan with it. */
export const pinchStep = (
  view: Viewport,
  before: { readonly distance: number; readonly mid: Point },
  after: { readonly distance: number; readonly mid: Point },
): Viewport => {
  if (before.distance <= 0) return view;
  const panned = panBy(view, after.mid.x - before.mid.x, after.mid.y - before.mid.y);
  return zoomAt(panned, after.mid, after.distance / before.distance);
};
