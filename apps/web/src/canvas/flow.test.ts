import type { CellId, Workbook } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { translatorFor } from '../i18n/translate.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity, operation, renamePrices } from '../workbook/test-kit.js';
import {
  MIN_ARROW_LENGTH,
  arrowEnds,
  arrowInView,
  borderPoint,
  bundleLinks,
  cellIdAt,
  cellPlaces,
  curvePath,
  flowGraphOf,
  flowLinks,
  linkIsOpen,
  linkedPlaces,
  linksOfCell,
  loopShape,
  planFlow,
  positionLabel,
  referenceLabel,
  tableMode,
  toggleAllModes,
  toggleTableMode,
  trunkShape,
  trunkWidth,
  type FlowLink,
  type FlowModes,
} from './flow.js';

const t = translatorFor('en');
const id = (value: string) => value as CellId;

const linksOf = (workbook: Workbook) => {
  const graph = flowGraphOf(workbook);
  if (graph === undefined) throw new Error('no graph');
  return flowLinks(graph, cellPlaces(workbook));
};
const pairs = (links: readonly FlowLink[]) => links.map((link) => `${link.from} > ${link.to}`);

describe('links from the dependency graph', () => {
  it('finds every link of the sample, from source to dependent', () => {
    expect(pairs(linksOf(sampleWorkbook))).toEqual([
      'order-quantity-1 > order-total-1',
      'order-quantity-2 > order-total-2',
      'order-quantity-3 > order-total-3',
      'order-total-1 > order-total-4',
      'order-total-2 > order-total-4',
      'order-total-3 > order-total-4',
      'prices-unit-1 > order-total-1',
      'prices-unit-2 > order-total-2',
      'prices-unit-3 > order-total-3',
    ]);
    const crossing = linksOf(sampleWorkbook).filter((link) => link.fromTable !== link.toTable);
    expect(crossing).toHaveLength(3);
    expect(crossing.every((link) => link.fromTable === 'prices' && link.toTable === 'order')).toBe(
      true,
    );
  });

  it('leaves out links to a cell whose row is gone (the panel lists them as deleted)', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const prices = sampleWorkbook.tables[0]!;
    const row = prices.rows[0]!;
    const cells = prices.cells.filter((cell) => cell.rowId === row.id);
    expect(
      store.dispatch(operation({ kind: 'removeRow', tableId: 'prices', row, index: 0, cells })).ok,
    ).toBe(true);
    const workbook = store.getState().workbook;
    expect(pairs(linksOf(workbook))).not.toContain('prices-unit-1 > order-total-1');
    const graph = flowGraphOf(workbook);
    expect(linksOfCell(graph, id('order-total-1')).incoming).toContain('prices-unit-1');
    expect(referenceLabel(workbook, cellPlaces(workbook), id('prices-unit-1'), t)).toBe(
      t('flow.deletedCell'),
    );
  });

  it('lists a cell’s incoming and outgoing links', () => {
    const graph = flowGraphOf(sampleWorkbook);
    expect(linksOfCell(graph, id('order-total-1'))).toEqual({
      incoming: ['order-quantity-1', 'prices-unit-1'],
      outgoing: ['order-total-4'],
    });
    expect(linksOfCell(graph, id('prices-item-1'))).toEqual({ incoming: [], outgoing: [] });
    expect(linksOfCell(graph, undefined)).toEqual({ incoming: [], outgoing: [] });
    expect(linksOfCell(undefined, id('order-total-1'))).toEqual({ incoming: [], outgoing: [] });
  });

  it('measures each linked cell once', () => {
    const places = cellPlaces(sampleWorkbook);
    const linked = linkedPlaces(linksOf(sampleWorkbook), places);
    expect(linked.map((place) => place.cellId).sort()).toEqual(
      [
        'order-quantity-1',
        'order-quantity-2',
        'order-quantity-3',
        'order-total-1',
        'order-total-2',
        'order-total-3',
        'order-total-4',
        'prices-unit-1',
        'prices-unit-2',
        'prices-unit-3',
      ].sort(),
    );
    expect(places.get(id('order-total-4'))).toEqual({
      cellId: 'order-total-4',
      tableId: 'order',
      rowId: 'order-r4',
      columnId: 'order-total',
      row: 3,
      col: 2,
    });
  });
});

describe('references as Table.Field', () => {
  const places = cellPlaces(sampleWorkbook);

  it('names a cell by its table, field and row', () => {
    expect(referenceLabel(sampleWorkbook, places, id('prices-unit-2'), t)).toBe(
      'Prices.Unit price, row 2',
    );
    expect(
      positionLabel(
        sampleWorkbook,
        { tableId: 'order', rowId: 'order-r4', columnId: 'order-item' },
        t,
      ),
    ).toBe('Order.Item, row 4');
    expect(
      positionLabel(sampleWorkbook, { tableId: 'order', rowId: 'gone', columnId: 'order-item' }, t),
    ).toBeUndefined();
    expect(referenceLabel(sampleWorkbook, places, id('nowhere'), t)).toBe('A deleted cell');
  });

  it('follows renames, because references hold IDs, not names', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    store.dispatch(renamePrices('Prices', 'Costs'));
    store.dispatch(
      operation({
        kind: 'renameColumn',
        tableId: 'prices',
        columnId: 'prices-unit',
        from: 'Unit price',
        to: 'Cost',
      }),
    );
    const renamed = store.getState().workbook;
    expect(referenceLabel(renamed, cellPlaces(renamed), id('prices-unit-1'), t)).toBe(
      'Costs.Cost, row 1',
    );
    // The links are the same ones.
    expect(pairs(linksOf(renamed))).toEqual(pairs(linksOf(sampleWorkbook)));
  });

  it('finds the cell at a position, if one was stored there', () => {
    expect(
      cellIdAt(sampleWorkbook, { tableId: 'order', rowId: 'order-r1', columnId: 'order-total' }),
    ).toBe('order-total-1');
    expect(
      cellIdAt(sampleWorkbook, { tableId: 'order', rowId: 'order-r4', columnId: 'order-quantity' }),
    ).toBeUndefined();
  });

  it('labels in every language', () => {
    expect(referenceLabel(sampleWorkbook, places, id('prices-unit-1'), translatorFor('ru'))).toBe(
      'Prices.Unit price, строка 1',
    );
    expect(referenceLabel(sampleWorkbook, places, id('prices-unit-1'), translatorFor('es'))).toBe(
      'Prices.Unit price, fila 1',
    );
  });
});

describe('open and bundled arrows', () => {
  const links = linksOf(sampleWorkbook);
  const open: FlowModes = { global: 'open', tables: new Map() };
  const everywhere = () => true;

  it('takes a table’s own toggle over the global one', () => {
    const modes: FlowModes = { global: 'open', tables: new Map([['prices', 'bundled']]) };
    expect(tableMode(modes, 'prices')).toBe('bundled');
    expect(tableMode(modes, 'order')).toBe('open');
    const crossing = links.find((link) => link.fromTable === 'prices')!;
    const inside = links.find((link) => link.fromTable === 'order')!;
    expect(linkIsOpen(modes, crossing)).toBe(false);
    expect(linkIsOpen(modes, inside)).toBe(true);
    expect(tableMode({ global: 'bundled', tables: new Map([['order', 'open']]) }, 'order')).toBe(
      'open',
    );
  });

  it('flips every table with the global toggle and drops the per-table choices', () => {
    const mixed: FlowModes = { global: 'open', tables: new Map([['prices', 'bundled']]) };
    const all = toggleAllModes(mixed);
    expect(all.global).toBe('bundled');
    expect(all.tables.size).toBe(0);
    expect(toggleAllModes(all).global).toBe('open');
    expect(mixed.tables.get('prices')).toBe('bundled');
  });

  it('flips one table with its own toggle and leaves the others alone', () => {
    const once = toggleTableMode(open, 'prices');
    expect(tableMode(once, 'prices')).toBe('bundled');
    expect(tableMode(once, 'order')).toBe('open');
    expect(open.tables.size).toBe(0);
    const bundled: FlowModes = { global: 'bundled', tables: new Map() };
    expect(tableMode(toggleTableMode(bundled, 'order'), 'order')).toBe('open');
    expect(tableMode(toggleTableMode(once, 'prices'), 'prices')).toBe('open');
  });

  it('bundles the links between the same two tables into one trunk with a count', () => {
    expect(bundleLinks(links)).toEqual([
      { fromTable: 'order', toTable: 'order', count: 6 },
      { fromTable: 'prices', toTable: 'order', count: 3 },
    ]);
    expect(bundleLinks([])).toEqual([]);
  });

  it('plans open arrows one by one, and bundles the rest', () => {
    expect(planFlow(links, open, everywhere)).toEqual({
      open: links,
      trunks: [],
      autoBundled: false,
    });
    const prices: FlowModes = { global: 'open', tables: new Map([['prices', 'bundled']]) };
    const plan = planFlow(links, prices, everywhere);
    expect(plan.open).toHaveLength(6);
    expect(plan.trunks).toEqual([{ fromTable: 'prices', toTable: 'order', count: 3 }]);
    expect(planFlow(links, { global: 'bundled', tables: new Map() }, everywhere).trunks).toEqual(
      bundleLinks(links),
    );
  });

  it('draws only the open arrows in view', () => {
    const plan = planFlow(links, open, (link) => link.fromTable === 'prices');
    expect(pairs(plan.open)).toEqual([
      'prices-unit-1 > order-total-1',
      'prices-unit-2 > order-total-2',
      'prices-unit-3 > order-total-3',
    ]);
    expect(plan.trunks).toEqual([]);
  });

  it('bundles everything automatically beyond the limit of arrows in view', () => {
    expect(planFlow(links, open, everywhere, links.length).autoBundled).toBe(false);
    const over = planFlow(links, open, everywhere, links.length - 1);
    expect(over).toEqual({ open: [], trunks: bundleLinks(links), autoBundled: true });
    // Arrows out of view do not count.
    expect(planFlow(links, open, (link) => link.fromTable === 'prices', 3).autoBundled).toBe(false);
  });
});

describe('arrow shapes', () => {
  const box = { x: 0, y: 0, width: 100, height: 50 };

  it('finds where a line from the centre leaves a rectangle', () => {
    expect(borderPoint(box, { x: 500, y: 25 })).toEqual({ x: 100, y: 25 });
    expect(borderPoint(box, { x: -500, y: 25 })).toEqual({ x: 0, y: 25 });
    expect(borderPoint(box, { x: 50, y: 500 })).toEqual({ x: 50, y: 50 });
    expect(borderPoint(box, { x: 50, y: 25 })).toEqual({ x: 50, y: 25 });
    // Inside the rectangle: the point itself (no further than the target).
    expect(borderPoint(box, { x: 60, y: 25 })).toEqual({ x: 60, y: 25 });
  });

  it('starts and ends arrows on the borders facing each other', () => {
    expect(arrowEnds(box, { x: 300, y: 0, width: 100, height: 50 })).toEqual({
      start: { x: 100, y: 25 },
      end: { x: 300, y: 25 },
    });
    // Just far enough apart for an arrow between the borders.
    expect(
      arrowEnds(box, { x: 100 + MIN_ARROW_LENGTH, y: 0, width: 100, height: 50 }).start,
    ).toEqual({ x: 100, y: 25 });
  });

  it('joins cells side by side centre to centre (their borders touch)', () => {
    expect(arrowEnds(box, { x: 100, y: 0, width: 100, height: 50 })).toEqual({
      start: { x: 50, y: 25 },
      end: { x: 150, y: 25 },
    });
    expect(arrowEnds(box, { x: 0, y: 50 + MIN_ARROW_LENGTH - 1, width: 100, height: 50 })).toEqual({
      start: { x: 50, y: 25 },
      end: { x: 50, y: 25 + 50 + MIN_ARROW_LENGTH - 1 },
    });
  });

  it('curves sideways, and bows out to the right when the ends are above each other', () => {
    expect(curvePath({ x: 0, y: 0 }, { x: 200, y: 50 })).toBe('M 0 0 C 100 0 100 50 200 50');
    expect(curvePath({ x: 200, y: 0 }, { x: 0, y: 50 })).toBe('M 200 0 C 100 0 100 50 0 50');
    expect(curvePath({ x: 0, y: 0 }, { x: 10, y: 400 })).toBe('M 0 0 C 100 0 110 400 10 400');
    expect(curvePath({ x: 0, y: 0 }, { x: 0, y: 20 })).toBe('M 0 0 C 40 0 40 20 0 20');
  });

  it('shifts a trunk to its right, so opposite trunks do not overlap', () => {
    const right = { x: 300, y: 0, width: 100, height: 50 };
    expect(trunkShape(box, right)).toEqual({ path: 'M 100 31 L 300 31', label: { x: 200, y: 31 } });
    expect(trunkShape(right, box)).toEqual({ path: 'M 300 19 L 100 19', label: { x: 200, y: 19 } });
  });

  it('loops a trunk within one table out of its right side', () => {
    expect(loopShape({ x: 0, y: 0, width: 100, height: 100 })).toEqual({
      path: 'M 100 35 C 148 35 148 65 100 65',
      label: { x: 136, y: 50 },
    });
  });

  it('makes trunks thicker for more links, within limits', () => {
    expect(trunkWidth(1)).toBe(2);
    expect(trunkWidth(4)).toBe(5);
    expect(trunkWidth(10_000)).toBe(8);
    expect(trunkWidth(0)).toBe(2);
  });

  it('tells whether an arrow is in view, flat ones included', () => {
    const view = { x: 0, y: 0, width: 100, height: 100 };
    expect(arrowInView({ x: -50, y: 50 }, { x: 150, y: 50 }, view)).toBe(true);
    expect(arrowInView({ x: 50, y: -50 }, { x: 50, y: 150 }, view)).toBe(true);
    expect(arrowInView({ x: 200, y: 200 }, { x: 300, y: 300 }, view)).toBe(false);
  });
});
