import type { CellId, Table } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { FlowArrows, cellRectOf, drawFlow, linkEnds } from './FlowArrows.js';
import {
  bundleLinks,
  cellPlaces,
  flowGraphOf,
  flowLinks,
  trunkWidth as trunkWidthOf,
  type FlowLink,
} from './flow.js';
import type { Rect } from './viewport.js';

const graph = flowGraphOf(sampleWorkbook)!;
const links = flowLinks(graph, cellPlaces(sampleWorkbook));
const tables = new Map<string, Table>(sampleWorkbook.tables.map((table) => [table.id, table]));
const id = (value: string) => value as CellId;
const crossing = links.find((link) => link.from === 'prices-unit-1')!;
const inside = links.find((link) => link.from === 'order-quantity-1')!;
const NONE = new Map<string, Rect>();
const count = (html: string, part: string) => html.split(part).length - 1;

describe('arrow ends', () => {
  it('uses the measured cell, or the whole table when its table is not rendered', () => {
    const measured = new Map<string, Rect>([
      ['prices-unit-1', { x: 1, y: 2, width: 3, height: 4 }],
    ]);
    expect(cellRectOf(crossing, 'from', measured, tables)).toEqual({
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    });
    // Order is at (560, 40), 560 × 320.
    expect(cellRectOf(crossing, 'to', measured, tables)).toEqual({
      x: 560,
      y: 40,
      width: 560,
      height: 320,
    });
    expect(cellRectOf({ ...crossing, toTable: 'gone' }, 'to', measured, tables)).toBeUndefined();
  });

  it('ends an arrow from an unrendered table on that table’s border', () => {
    // Prices (40, 40, 480 × 320) and Order (560, 40, 560 × 320) side by side.
    expect(linkEnds(crossing, NONE, tables)).toEqual({
      start: { x: 520, y: 200 },
      end: { x: 560, y: 200 },
    });
  });

  it('draws no arrow inside a table until both of its cells are measured', () => {
    expect(linkEnds(inside, NONE, tables)).toBeUndefined();
    const measured = new Map<string, Rect>([
      ['order-quantity-1', { x: 700, y: 100, width: 100, height: 28 }],
      ['order-total-1', { x: 800, y: 100, width: 120, height: 28 }],
    ]);
    expect(linkEnds(inside, measured, tables)).toEqual({
      // Side by side: centre to centre.
      start: { x: 750, y: 114 },
      end: { x: 860, y: 114 },
    });
  });
});

describe('drawFlow', () => {
  it('draws open arrows, marking those of the selected cell', () => {
    const plan = { open: [crossing], trunks: [], autoBundled: false };
    const drawing = drawFlow(plan, NONE, tables, id('order-total-1'));
    expect(drawing.arrows).toEqual([
      {
        key: 'prices-unit-1>order-total-1',
        path: 'M 520 200 C 560 200 520 200 560 200',
        selected: true,
      },
    ]);
    expect(drawFlow(plan, NONE, tables, id('prices-unit-2')).arrows[0]?.selected).toBe(false);
  });

  it('draws trunks between tables and loops within one, with their counts', () => {
    const plan = { open: [], trunks: bundleLinks(links), autoBundled: false };
    const drawing = drawFlow(plan, NONE, tables, undefined);
    expect(drawing.arrows).toEqual([]);
    expect(drawing.trunks.map(({ key, count, width }) => ({ key, count, width }))).toEqual([
      { key: 'order>order', count: 6, width: trunkWidthOf(6) },
      { key: 'prices>order', count: 3, width: trunkWidthOf(3) },
    ]);
    expect(drawing.trunks[0]?.path.startsWith('M 1120 152 C')).toBe(true);
  });

  it('skips links and trunks of tables that are gone', () => {
    const gone: FlowLink = { ...crossing, fromTable: 'gone' };
    expect(
      drawFlow(
        {
          open: [gone],
          trunks: [{ fromTable: 'gone', toTable: 'order', count: 1 }],
          autoBundled: false,
        },
        NONE,
        tables,
        undefined,
      ),
    ).toEqual({ arrows: [], trunks: [] });
  });
});

describe('FlowArrows', () => {
  it('is decorative: hidden from assistive technology, and never in the pointer’s way', () => {
    const plan = { open: [crossing], trunks: bundleLinks([inside]), autoBundled: false };
    const html = renderToStaticMarkup(
      <FlowArrows drawing={drawFlow(plan, NONE, tables, undefined)} />,
    );
    expect(html).toMatch(/^<svg class="flow" aria-hidden="true" focusable="false">/);
    expect(count(html, 'class="flow__arrow"')).toBe(1);
    expect(count(html, 'class="flow__trunk"')).toBe(1);
    expect(html).toContain('<text class="flow__count"');
    expect(html).toMatch(/marker-end="url\(#flow-head-[\w-]+\)"/);
    expect(html).not.toContain('role=');
  });

  it('draws nothing when there is nothing to draw', () => {
    expect(renderToStaticMarkup(<FlowArrows drawing={{ arrows: [], trunks: [] }} />)).toBe('');
  });
});
