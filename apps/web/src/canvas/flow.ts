// Flow arrows as pure functions: which cells feed which (from the engine's dependency graph),
// how references are named, which arrows are drawn one by one and which are bundled, and the
// shapes they are drawn with. Everything is found by stable IDs; names are looked up at the end,
// so renaming a table or a column never breaks an arrow or a link.
import { maxOpenFlowArrows, type CellId, type Workbook } from '@livetables/contracts';
import { buildWorkbookGraph, type WorkbookGraph } from '@livetables/engine';
import type { Translate } from '../i18n/translate.js';
import { intersects, type Point, type Rect } from './viewport.js';

/** One dependency between two existing cells: `from` is read by (or feeds) `to`. */
export interface FlowLink {
  readonly from: CellId;
  readonly to: CellId;
  readonly fromTable: string;
  readonly toTable: string;
}

/** Where a cell is: its table, row and column, by ID and position. */
export interface CellPlace {
  readonly cellId: CellId;
  readonly tableId: string;
  readonly rowId: string;
  readonly columnId: string;
  readonly row: number;
  readonly col: number;
}

/** The workbook's dependency graph; undefined when it has none (a cycle the store refuses). */
export const flowGraphOf = (workbook: Workbook): WorkbookGraph | undefined => {
  const built = buildWorkbookGraph(workbook);
  return built.ok ? built.graph : undefined;
};

/** Every cell that still has its row and column, by ID. */
export const cellPlaces = (workbook: Workbook): ReadonlyMap<CellId, CellPlace> => {
  const places = new Map<CellId, CellPlace>();
  for (const table of workbook.tables) {
    const rows = new Map(table.rows.map((row, index) => [row.id, index]));
    const columns = new Map(table.columns.map((column, index) => [column.id, index]));
    for (const cell of table.cells) {
      const row = rows.get(cell.rowId);
      const col = columns.get(cell.columnId);
      if (row === undefined || col === undefined) continue;
      places.set(cell.id, {
        cellId: cell.id,
        tableId: table.id,
        rowId: cell.rowId,
        columnId: cell.columnId,
        row,
        col,
      });
    }
  }
  return places;
};

/** Every dependency between existing cells, source to dependent, in the graph's order. */
export const flowLinks = (
  graph: WorkbookGraph,
  places: ReadonlyMap<CellId, CellPlace>,
): readonly FlowLink[] =>
  graph.graph.edges.flatMap((edge) => {
    const from = places.get(edge.from);
    const to = places.get(edge.to);
    if (from === undefined || to === undefined) return [];
    return [{ from: edge.from, to: edge.to, fromTable: from.tableId, toTable: to.tableId }];
  });

/** The cells at either end of some link, each once (what the canvas measures). */
export const linkedPlaces = (
  links: readonly FlowLink[],
  places: ReadonlyMap<CellId, CellPlace>,
): readonly CellPlace[] => {
  const ids = new Set(links.flatMap((link) => [link.from, link.to]));
  return [...ids].flatMap((id) => {
    const place = places.get(id);
    return place === undefined ? [] : [place];
  });
};

/** A grid position by IDs (a cell there may not exist yet). */
export interface CellPosition {
  readonly tableId: string;
  readonly rowId: string;
  readonly columnId: string;
}

/**
 * A position as people read it, "Table.Field, row N", from the current names of the table and
 * column its IDs point to; undefined when one of them is gone.
 */
export const positionLabel = (
  workbook: Workbook,
  position: CellPosition,
  t: Translate,
): string | undefined => {
  const table = workbook.tables.find((candidate) => candidate.id === position.tableId);
  const column = table?.columns.find((candidate) => candidate.id === position.columnId);
  const row = table?.rows.findIndex((candidate) => candidate.id === position.rowId) ?? -1;
  if (table === undefined || column === undefined || row === -1) return undefined;
  return t('flow.reference', { table: table.name, field: column.name, row: row + 1 });
};

/** A reference by cell ID, labelled as `positionLabel`; a cell that is gone reads as deleted. */
export const referenceLabel = (
  workbook: Workbook,
  places: ReadonlyMap<CellId, CellPlace>,
  cellId: CellId,
  t: Translate,
): string => {
  const place = places.get(cellId);
  return (
    (place === undefined ? undefined : positionLabel(workbook, place, t)) ?? t('flow.deletedCell')
  );
};

/** The ID of the cell at a position; undefined when nothing was ever stored there. */
export const cellIdAt = (workbook: Workbook, position: CellPosition): CellId | undefined =>
  workbook.tables
    .find((table) => table.id === position.tableId)
    ?.cells.find((cell) => cell.rowId === position.rowId && cell.columnId === position.columnId)
    ?.id;

/** What a cell reads (incoming, deleted cells included) and what reads it (outgoing). */
export interface CellLinks {
  readonly incoming: readonly CellId[];
  readonly outgoing: readonly CellId[];
}

const NO_LINKS: CellLinks = { incoming: [], outgoing: [] };

export const linksOfCell = (
  graph: WorkbookGraph | undefined,
  cellId: CellId | undefined,
): CellLinks =>
  graph === undefined || cellId === undefined
    ? NO_LINKS
    : {
        incoming: graph.graph.dependencies.get(cellId) ?? [],
        outgoing: graph.graph.dependents.get(cellId) ?? [],
      };

// ---- open and bundled arrows ------------------------------------------------------------------

/** Arrows one by one ("open"), or bundled into one trunk per pair of tables. */
export type ArrowMode = 'open' | 'bundled';

export interface FlowModes {
  /** The global toggle. */
  readonly global: ArrowMode;
  /** Per-table toggles, over the global one. */
  readonly tables: ReadonlyMap<string, ArrowMode>;
}

export const tableMode = (modes: FlowModes, tableId: string): ArrowMode =>
  modes.tables.get(tableId) ?? modes.global;

const flipped = (mode: ArrowMode): ArrowMode => (mode === 'open' ? 'bundled' : 'open');

/** The global toggle: flips every table at once, so per-table choices are dropped. */
export const toggleAllModes = (modes: FlowModes): FlowModes => ({
  global: flipped(modes.global),
  tables: new Map(),
});

/** The per-table toggle: flips one table, leaving the others as they are. */
export const toggleTableMode = (modes: FlowModes, tableId: string): FlowModes => {
  const tables = new Map(modes.tables);
  tables.set(tableId, flipped(tableMode(modes, tableId)));
  return { global: modes.global, tables };
};

/** A link is drawn on its own only when both of its tables show their arrows open. */
export const linkIsOpen = (modes: FlowModes, link: FlowLink): boolean =>
  tableMode(modes, link.fromTable) === 'open' && tableMode(modes, link.toTable) === 'open';

/** The bundled links from one table to another (or within one table), with how many. */
export interface Trunk {
  readonly fromTable: string;
  readonly toTable: string;
  readonly count: number;
}

/** One trunk per ordered pair of tables, sorted by the pair. */
export const bundleLinks = (links: readonly FlowLink[]): readonly Trunk[] => {
  const counts = new Map<string, Trunk>();
  for (const link of links) {
    const key = `${link.fromTable}\u0000${link.toTable}`;
    const count = (counts.get(key)?.count ?? 0) + 1;
    counts.set(key, { fromTable: link.fromTable, toTable: link.toTable, count });
  }
  return [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, trunk]) => trunk);
};

export interface FlowPlan {
  /** The open arrows in view, each drawn on its own. */
  readonly open: readonly FlowLink[];
  /** Everything bundled, as trunks. */
  readonly trunks: readonly Trunk[];
  /** More than `max` open arrows were in view, so all are bundled. */
  readonly autoBundled: boolean;
}

/**
 * What to draw: open links that `inView` accepts one by one, and every other link bundled. With
 * more than `max` open arrows in view, everything is bundled instead.
 */
export const planFlow = (
  links: readonly FlowLink[],
  modes: FlowModes,
  inView: (link: FlowLink) => boolean,
  max: number = maxOpenFlowArrows,
): FlowPlan => {
  const open = links.filter((link) => linkIsOpen(modes, link));
  const shown = open.filter(inView);
  if (shown.length > max) return { open: [], trunks: bundleLinks(links), autoBundled: true };
  return {
    open: shown,
    trunks: bundleLinks(links.filter((link) => !linkIsOpen(modes, link))),
    autoBundled: false,
  };
};

// ---- shapes ---------------------------------------------------------------------------------

/** The least sideways bow of an arrow, in canvas units, so short and vertical ones still curve. */
export const MIN_BOW = 40;
/** How far a trunk is shifted to its right, so two opposite trunks between two tables do not overlap. */
export const TRUNK_OFFSET = 6;
/** How far a loop (a trunk within one table) reaches out of the table's right side. */
export const LOOP_REACH = 48;

export const centerOf = (rect: Rect): Point => ({
  x: rect.x + rect.width / 2,
  y: rect.y + rect.height / 2,
});

/** Where the line from the rectangle's centre toward `toward` crosses its border. */
export const borderPoint = (rect: Rect, toward: Point): Point => {
  const center = centerOf(rect);
  const dx = toward.x - center.x;
  const dy = toward.y - center.y;
  if (dx === 0 && dy === 0) return center;
  const scale = Math.min(
    dx === 0 ? Infinity : rect.width / 2 / Math.abs(dx),
    dy === 0 ? Infinity : rect.height / 2 / Math.abs(dy),
    1,
  );
  return { x: center.x + dx * scale, y: center.y + dy * scale };
};

/** The shortest arrow drawn border to border; closer cells (neighbours) join centre to centre. */
export const MIN_ARROW_LENGTH = 24;

/**
 * The two ends of an arrow between two rectangles: on their borders, facing each other; from
 * centre to centre when the borders are too close for an arrow (cells side by side).
 */
export const arrowEnds = (from: Rect, to: Rect): { readonly start: Point; readonly end: Point } => {
  const start = borderPoint(from, centerOf(to));
  const end = borderPoint(to, centerOf(from));
  return Math.hypot(end.x - start.x, end.y - start.y) < MIN_ARROW_LENGTH
    ? { start: centerOf(from), end: centerOf(to) }
    : { start, end };
};

const round = (value: number): string => String(Math.round(value * 10) / 10);
const pair = (point: Point): string => `${round(point.x)} ${round(point.y)}`;

/**
 * A curved path from `a` to `b` that leaves and arrives sideways. Ends that are almost above each
 * other bow out to the right instead.
 */
export const curvePath = (a: Point, b: Point): string => {
  const across = b.x - a.x;
  if (Math.abs(across) < MIN_BOW) {
    const bow = Math.max(MIN_BOW, Math.abs(b.y - a.y) / 4);
    return `M ${pair(a)} C ${pair({ x: a.x + bow, y: a.y })} ${pair({ x: b.x + bow, y: b.y })} ${pair(b)}`;
  }
  const bow = Math.max(Math.abs(across) / 2, MIN_BOW) * Math.sign(across);
  return `M ${pair(a)} C ${pair({ x: a.x + bow, y: a.y })} ${pair({ x: b.x - bow, y: b.y })} ${pair(b)}`;
};

/** A straight trunk between two tables, shifted to its right; and where its count goes. */
export const trunkShape = (
  from: Rect,
  to: Rect,
): { readonly path: string; readonly label: Point } => {
  const { start, end } = arrowEnds(from, to);
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  // The right-hand normal of the direction (screen y points down).
  const normal =
    length === 0
      ? { x: 0, y: 0 }
      : { x: -(end.y - start.y) / length, y: (end.x - start.x) / length };
  const shift = (point: Point): Point => ({
    x: point.x + normal.x * TRUNK_OFFSET,
    y: point.y + normal.y * TRUNK_OFFSET,
  });
  const a = shift(start);
  const b = shift(end);
  return { path: `M ${pair(a)} L ${pair(b)}`, label: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
};

/** A trunk within one table: a loop out of its right side and back; and where its count goes. */
export const loopShape = (rect: Rect): { readonly path: string; readonly label: Point } => {
  const right = rect.x + rect.width;
  const top = rect.y + rect.height * 0.35;
  const bottom = rect.y + rect.height * 0.65;
  return {
    path: `M ${pair({ x: right, y: top })} C ${pair({ x: right + LOOP_REACH, y: top })} ${pair({ x: right + LOOP_REACH, y: bottom })} ${pair({ x: right, y: bottom })}`,
    label: { x: right + (LOOP_REACH * 3) / 4, y: rect.y + rect.height / 2 },
  };
};

/** How thick a trunk is: thicker for more links, within limits. */
export const trunkWidth = (count: number): number =>
  Math.min(2 + Math.log2(Math.max(count, 1)) * 1.5, 8);

/** The rectangle around both ends of an arrow (what decides whether it is in view). */
export const boundsOfEnds = (a: Point, b: Point): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(b.x - a.x),
  height: Math.abs(b.y - a.y),
});

/** Whether an arrow between two points is in view (a straight one touching it counts). */
export const arrowInView = (a: Point, b: Point, view: Rect): boolean => {
  const box = boundsOfEnds(a, b);
  // Give flat (horizontal or vertical) arrows some thickness, so they can intersect the view.
  return intersects(
    { ...box, width: Math.max(box.width, 1), height: Math.max(box.height, 1) },
    view,
  );
};
