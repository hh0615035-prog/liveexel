// The flow arrows, drawn over the tables in canvas units. They are decorative (hidden from
// assistive technology): the Dependencies panel lists the same links in words.
import type { CellId, Table } from '@livetables/contracts';
import { useId } from 'react';
import {
  arrowEnds,
  curvePath,
  loopShape,
  trunkShape,
  trunkWidth,
  type FlowLink,
  type FlowPlan,
} from './flow.js';
import { tableRect, type Point, type Rect } from './viewport.js';

/** The radius of the circle a trunk's count sits in, in canvas units. */
export const BADGE_RADIUS = 13;

export interface DrawnArrow {
  readonly key: string;
  readonly path: string;
  /** It starts or ends at the selected cell. */
  readonly selected: boolean;
}

export interface DrawnTrunk {
  readonly key: string;
  readonly path: string;
  readonly label: Point;
  readonly count: number;
  readonly width: number;
}

export interface FlowDrawing {
  readonly arrows: readonly DrawnArrow[];
  readonly trunks: readonly DrawnTrunk[];
}

/**
 * Where a cell is for an arrow: measured when its table is rendered, otherwise its whole table
 * (the arrow then ends at the table's border).
 */
export const cellRectOf = (
  link: FlowLink,
  end: 'from' | 'to',
  measured: ReadonlyMap<string, Rect>,
  tables: ReadonlyMap<string, Table>,
): Rect | undefined => {
  const cellId = end === 'from' ? link.from : link.to;
  const tableId = end === 'from' ? link.fromTable : link.toTable;
  const rect = measured.get(cellId);
  if (rect !== undefined) return rect;
  const table = tables.get(tableId);
  return table === undefined ? undefined : tableRect(table);
};

/** The ends of an open arrow; undefined when they cannot be told apart (an unmeasured table). */
export const linkEnds = (
  link: FlowLink,
  measured: ReadonlyMap<string, Rect>,
  tables: ReadonlyMap<string, Table>,
): { readonly start: Point; readonly end: Point } | undefined => {
  const from = cellRectOf(link, 'from', measured, tables);
  const to = cellRectOf(link, 'to', measured, tables);
  if (from === undefined || to === undefined) return undefined;
  if (link.fromTable === link.toTable && !(measured.has(link.from) && measured.has(link.to))) {
    return undefined;
  }
  return arrowEnds(from, to);
};

/** The shapes to draw for a plan. */
export const drawFlow = (
  plan: FlowPlan,
  measured: ReadonlyMap<string, Rect>,
  tables: ReadonlyMap<string, Table>,
  selected: CellId | undefined,
): FlowDrawing => ({
  arrows: plan.open.flatMap((link) => {
    const ends = linkEnds(link, measured, tables);
    if (ends === undefined) return [];
    return [
      {
        key: `${link.from}>${link.to}`,
        path: curvePath(ends.start, ends.end),
        selected: link.from === selected || link.to === selected,
      },
    ];
  }),
  trunks: plan.trunks.flatMap((trunk) => {
    const from = tables.get(trunk.fromTable);
    const to = tables.get(trunk.toTable);
    if (from === undefined || to === undefined) return [];
    const shape =
      trunk.fromTable === trunk.toTable
        ? loopShape(tableRect(from))
        : trunkShape(tableRect(from), tableRect(to));
    return [
      {
        key: `${trunk.fromTable}>${trunk.toTable}`,
        ...shape,
        count: trunk.count,
        width: trunkWidth(trunk.count),
      },
    ];
  }),
});

export function FlowArrows({ drawing }: { readonly drawing: FlowDrawing }) {
  const baseId = useId().replace(/[^\w-]/g, '');
  const headId = `flow-head-${baseId}`;
  const dotId = `flow-dot-${baseId}`;
  if (drawing.arrows.length === 0 && drawing.trunks.length === 0) return null;
  return (
    <svg className="flow" aria-hidden="true" focusable="false">
      <defs>
        <marker
          id={headId}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerUnits="userSpaceOnUse"
          markerWidth="10"
          markerHeight="10"
          orient="auto-start-reverse"
        >
          <path className="flow__head" d="M 0 0 L 10 5 L 0 10 z" />
        </marker>
        {/* A dot where an arrow starts: its source. */}
        <marker
          id={dotId}
          viewBox="0 0 10 10"
          refX="5"
          refY="5"
          markerUnits="userSpaceOnUse"
          markerWidth="6"
          markerHeight="6"
        >
          <circle className="flow__head" cx="5" cy="5" r="5" />
        </marker>
      </defs>
      {drawing.trunks.map((trunk) => (
        <g key={trunk.key} className="flow__bundle">
          <path
            className="flow__trunk"
            d={trunk.path}
            strokeWidth={trunk.width}
            markerEnd={`url(#${headId})`}
          />
          <circle className="flow__badge" cx={trunk.label.x} cy={trunk.label.y} r={BADGE_RADIUS} />
          <text className="flow__count" x={trunk.label.x} y={trunk.label.y}>
            {trunk.count}
          </text>
        </g>
      ))}
      {drawing.arrows.map((arrow) => (
        <path
          key={arrow.key}
          data-link={arrow.key}
          className={arrow.selected ? 'flow__arrow flow__arrow--selected' : 'flow__arrow'}
          d={arrow.path}
          markerStart={`url(#${dotId})`}
          markerEnd={`url(#${headId})`}
        />
      ))}
    </svg>
  );
}
