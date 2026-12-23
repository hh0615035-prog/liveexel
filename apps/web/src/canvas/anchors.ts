// Where cells are drawn on the canvas, measured from the page, in canvas units (the layer's own
// coordinates, before its pan and zoom). Measuring follows everything that moves a cell inside
// its table: the header wrapping, scrolling, frozen panes, merges, row heights.
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { CellPlace } from './flow.js';
import type { Rect } from './viewport.js';

const NOTHING: ReadonlyMap<string, Rect> = new Map();

/**
 * The cells of `places`, measured in `layer` (see `measureCells`): again whenever `places` or
 * `layout` changes, a grid in the layer scrolls, or a table or grid changes size. Panning and
 * zooming move nothing in canvas units, so they do not measure again.
 */
export const useMeasuredCells = (
  layerRef: RefObject<HTMLElement | null>,
  zoom: number,
  places: readonly CellPlace[],
  layout: string,
): ReadonlyMap<string, Rect> => {
  const [rects, setRects] = useState(NOTHING);
  const latest = useRef({ zoom, places });
  latest.current = { zoom, places };
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (layer === null) return;
    let frame = 0;
    const run = () => {
      frame = 0;
      setRects(measureCells(layer, latest.current.zoom, latest.current.places));
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(run);
    };
    run();
    // Scroll events do not bubble, but a capturing listener on the layer sees every grid's.
    layer.addEventListener('scroll', schedule, true);
    const observer = new ResizeObserver(schedule);
    for (const element of layer.querySelectorAll('.table-frame, [role="grid"]')) {
      observer.observe(element);
    }
    return () => {
      layer.removeEventListener('scroll', schedule, true);
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [layerRef, places, layout]);
  return rects;
};

const toCanvas = (box: DOMRect, layer: DOMRect, zoom: number): Rect => ({
  x: (box.left - layer.left) / zoom,
  y: (box.top - layer.top) / zoom,
  width: box.width / zoom,
  height: box.height / zoom,
});

/** `box` cut down to `within` (a cell partly scrolled out of its grid). */
const clip = (box: Rect, within: Rect): Rect => {
  const x = Math.min(Math.max(box.x, within.x), within.x + within.width);
  const y = Math.min(Math.max(box.y, within.y), within.y + within.height);
  const right = Math.max(Math.min(box.x + box.width, within.x + within.width), x);
  const bottom = Math.max(Math.min(box.y + box.height, within.y + within.height), y);
  return { x, y, width: right - x, height: bottom - y };
};

const quoted = (text: string): string => JSON.stringify(text);

/**
 * The rectangle of each cell whose table is rendered in `layer`: the cell itself when the grid
 * renders it, otherwise the edge of the grid it is scrolled past. Cells of tables that are not
 * rendered are left out.
 */
export const measureCells = (
  layer: HTMLElement,
  zoom: number,
  places: readonly CellPlace[],
): Map<string, Rect> => {
  const layerBox = layer.getBoundingClientRect();
  const grids = new Map<string, { readonly element: Element; readonly box: Rect } | undefined>();
  const gridOf = (tableId: string) => {
    if (!grids.has(tableId)) {
      const element = layer.querySelector(
        `.table-frame[data-table-id=${quoted(tableId)}] [role="grid"]`,
      );
      grids.set(
        tableId,
        element === null
          ? undefined
          : { element, box: toCanvas(element.getBoundingClientRect(), layerBox, zoom) },
      );
    }
    return grids.get(tableId);
  };

  const rects = new Map<string, Rect>();
  for (const place of places) {
    const grid = gridOf(place.tableId);
    if (grid === undefined) continue;
    const { element, box } = grid;
    const at = (selector: string) => {
      const found = element.querySelector(selector);
      return found === null ? undefined : toCanvas(found.getBoundingClientRect(), layerBox, zoom);
    };
    const cell = at(`[data-row="${String(place.row)}"][data-col="${String(place.col)}"]`);
    if (cell !== undefined) {
      rects.set(place.cellId, clip(cell, box));
      continue;
    }
    // Not rendered (scrolled away or covered by a merge): use its row and its column if they
    // are, otherwise the grid's edge on the side the cell is.
    const row = at(`[data-row="${String(place.row)}"]`);
    const column = at(`[data-col="${String(place.col)}"]`);
    const first = element.querySelector('[data-row]');
    const firstRow = first instanceof HTMLElement ? Number(first.dataset['row']) : 0;
    const y = row?.y ?? (place.row < firstRow ? box.y : box.y + box.height);
    const x = column?.x ?? box.x + box.width / 2;
    rects.set(
      place.cellId,
      clip({ x, y, width: column?.width ?? 0, height: row?.height ?? 0 }, box),
    );
  }
  return rects;
};
