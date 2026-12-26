import { Cell, Column, CustomBlock, MergedRange, Row, Workbook } from '@livetables/contracts';
import { diffWorkbooks, type DiffEntry } from '@livetables/engine';
import { describe, expect, it } from 'vitest';
import { cellWordsOf } from '../grid/words.js';
import { translatorFor } from '../i18n/translate.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import {
  DEFAULT_REVIEW_FILTER,
  entryText,
  filterEntries,
  reviewTargetOf,
  schemaSummaryText,
  type ReviewFilter,
} from './entries.js';

const t = translatorFor('en');
const words = cellWordsOf(t);

/** A changed copy of the sample workbook (the sample itself is never touched). */
const draftOf = (change: (draft: Workbook) => void): Workbook => {
  const draft = structuredClone(sampleWorkbook);
  change(draft);
  return Workbook.parse(draft);
};

const tableOf = (workbook: Workbook, tableId: string) => {
  const found = workbook.tables.find((table) => table.id === tableId);
  if (found === undefined) throw new Error(`no table ${tableId}`);
  return found;
};

const cellOf = (workbook: Workbook, cellId: string) => {
  const found = workbook.tables.flatMap((table) => table.cells).find((cell) => cell.id === cellId);
  if (found === undefined) throw new Error(`no cell ${cellId}`);
  return found;
};

const entry = (entries: readonly DiffEntry[], key: string): DiffEntry => {
  const found = entries.find((candidate) => candidate.key === key);
  if (found === undefined)
    throw new Error(`no entry ${key} in ${entries.map((e) => e.key).join()}`);
  return found;
};

/** One of each kind of change on the sample. */
const DRAFT = draftOf((draft) => {
  const order = tableOf(draft, 'order');
  cellOf(draft, 'order-quantity-1').value = { type: 'number', value: '5' };
  cellOf(draft, 'order-total-1').value = { type: 'currency', amount: '17.5', currency: 'USD' };
  cellOf(draft, 'order-item-2').style = { bold: true, backgroundColor: '#ffeeaa' };
  order.cells = order.cells.filter((cell) => cell.id !== 'order-item-3');
  order.columns.push(Column.parse({ id: 'order-note', name: 'Note', type: 'text', width: 120 }));
  order.cells.push(
    Cell.parse({
      id: 'order-note-1',
      rowId: 'order-r1',
      columnId: 'order-note',
      value: { type: 'text', value: 'hot' },
    }),
  );
  order.merges = [
    MergedRange.parse({
      topRowId: 'order-r4',
      leftColumnId: 'order-item',
      bottomRowId: 'order-r4',
      rightColumnId: 'order-quantity',
    }),
  ];
  const prices = tableOf(draft, 'prices');
  prices.rows = prices.rows.filter((row) => row.id !== 'prices-r3');
  prices.cells = prices.cells.filter((cell) => cell.rowId !== 'prices-r3');
  prices.rows[0] = Row.parse({ id: 'prices-r1', name: 'Hot drinks' });
  draft.customBlocks = [
    CustomBlock.parse({
      id: 'b1',
      name: 'Double',
      versions: [
        {
          version: 1,
          inputs: [],
          outputs: [{ key: 'value', type: 'number', source: { nodeId: 'n1', port: 'value' } }],
          body: {
            schemaVersion: 1,
            nodes: [
              {
                id: 'n1',
                kind: 'constant',
                kindVersion: 1,
                inputs: [],
                outputs: [{ key: 'value', type: 'number' }],
                config: { value: { type: 'number', value: '2' } },
              },
            ],
            edges: [],
          },
        },
      ],
    }),
  ];
});
const ENTRIES = diffWorkbooks(sampleWorkbook, DRAFT);

describe('filterEntries', () => {
  const keysOf = (filter: ReviewFilter) => filterEntries(ENTRIES, filter).map((each) => each.key);

  it('hides computed values by default and keeps everything else in order', () => {
    expect(keysOf(DEFAULT_REVIEW_FILTER)).toEqual([
      'row:prices:prices-r1',
      'row:prices:prices-r3',
      'column:order:order-note',
      'merge:order:order-r4:order-item:order-r4:order-quantity',
      'value:order:order-r1:order-quantity',
      'value:order:order-r3:order-item',
      'block:b1',
      'style:order:order-r2:order-item',
    ]);
    expect(keysOf({ ...DEFAULT_REVIEW_FILTER, computed: true })).toContain(
      'value:order:order-r1:order-total',
    );
  });

  it('keeps one group, and only the kinds of change asked for', () => {
    expect(keysOf({ ...DEFAULT_REVIEW_FILTER, group: 'style' })).toEqual([
      'style:order:order-r2:order-item',
    ]);
    expect(
      keysOf({ ...DEFAULT_REVIEW_FILTER, group: 'structure', changes: new Set(['removed']) }),
    ).toEqual(['row:prices:prices-r3']);
    expect(keysOf({ ...DEFAULT_REVIEW_FILTER, changes: new Set() })).toEqual([]);
  });
});

describe('reviewTargetOf', () => {
  const target = (key: string) => reviewTargetOf(entry(ENTRIES, key));

  it('locates cells, added columns and rows, and merges by grid position', () => {
    expect(target('value:order:order-r1:order-quantity')).toEqual({
      kind: 'position',
      tableId: 'order',
      rowId: 'order-r1',
      columnId: 'order-quantity',
    });
    expect(target('value:order:order-r3:order-item')).toMatchObject({ rowId: 'order-r3' });
    expect(target('column:order:order-note')).toEqual({
      kind: 'position',
      tableId: 'order',
      rowId: undefined,
      columnId: 'order-note',
    });
    expect(target('row:prices:prices-r1')).toEqual({
      kind: 'position',
      tableId: 'prices',
      rowId: 'prices-r1',
      columnId: undefined,
    });
    expect(target('merge:order:order-r4:order-item:order-r4:order-quantity')).toMatchObject({
      rowId: 'order-r4',
      columnId: 'order-item',
    });
  });

  it('shows the table of a removed row, and nothing for removed tables or custom blocks', () => {
    expect(target('row:prices:prices-r3')).toEqual({ kind: 'table', tableId: 'prices' });
    expect(target('block:b1')).toBeUndefined();
    const removed = diffWorkbooks(sampleWorkbook, { ...sampleWorkbook, tables: [] });
    expect(removed.map(reviewTargetOf)).toEqual([undefined, undefined]);
    expect(
      diffWorkbooks({ ...sampleWorkbook, tables: [] }, sampleWorkbook).map(reviewTargetOf),
    ).toEqual([
      { kind: 'table', tableId: 'prices' },
      { kind: 'table', tableId: 'order' },
    ]);
  });
});

describe('entryText', () => {
  const text = (key: string, translate = t) =>
    entryText(entry(ENTRIES, key), translate, cellWordsOf(translate));

  it('names cells by table, column and row, with canonical values', () => {
    expect(text('value:order:order-r1:order-quantity')).toEqual({
      title: 'Order.Quantity, row 1',
      detail: 'Value: 2 → 5',
    });
    expect(text('value:order:order-r1:order-total')).toEqual({
      title: 'Order.Line total, row 1',
      detail: 'Computed value: 7 USD → 17.5 USD',
    });
    expect(text('value:order:order-r3:order-item').detail).toBe('Value: Cake → (empty)');
  });

  it('lists changed fields in words, and counts the cells of added parts', () => {
    expect(text('style:order:order-r2:order-item').detail).toBe('Style: background color, bold');
    expect(text('column:order:order-note')).toEqual({
      title: 'Column Note in Order',
      detail: 'Cells: 1',
    });
    expect(text('row:prices:prices-r1')).toEqual({
      title: 'Row Hot drinks in Prices',
      detail: 'Changed: name',
    });
    expect(text('row:prices:prices-r3')).toEqual({
      title: 'Row 3 in Prices',
      detail: 'Cells: 2',
    });
    expect(text('merge:order:order-r4:order-item:order-r4:order-quantity')).toEqual({
      title: 'Merged cells in Order',
      detail: '',
    });
    expect(text('block:b1')).toEqual({ title: 'Custom block Double', detail: 'Versions: 0 → 1' });
  });

  it('describes a schema change in one line', () => {
    const draft = draftOf((next) => {
      delete cellOf(next, 'order-total-2').schema;
    });
    const [schema] = diffWorkbooks(sampleWorkbook, draft);
    expect(schema?.key).toBe('schema:order:order-r2:order-total');
    expect(schema === undefined ? '' : entryText(schema, t, words).detail).toMatch(
      /^Schema: nodes removed: \d+, edges removed: \d+$/,
    );
  });

  it('speaks the active language', () => {
    const ru = translatorFor('ru');
    expect(text('value:order:order-r3:order-item', ru).detail).toBe('Значение: Cake → (пусто)');
    expect(text('row:prices:prices-r3', ru).title).toBe('Строка 3 в таблице Prices');
  });
});

describe('schemaSummaryText', () => {
  const none = { nodesAdded: 0, nodesRemoved: 0, nodesChanged: 0, edgesAdded: 0, edgesRemoved: 0 };

  it('lists only the counts that are not zero', () => {
    expect(schemaSummaryText({ ...none, nodesAdded: 2, edgesRemoved: 1 }, t)).toBe(
      'nodes added: 2, edges removed: 1',
    );
    expect(
      schemaSummaryText(
        { nodesAdded: 1, nodesRemoved: 2, nodesChanged: 3, edgesAdded: 4, edgesRemoved: 5 },
        t,
      ),
    ).toBe('nodes added: 1, nodes removed: 2, nodes changed: 3, edges added: 4, edges removed: 5');
  });

  it('says the nodes were only reordered when no count changed', () => {
    expect(schemaSummaryText(none, t)).toBe('nodes reordered');
  });
});
