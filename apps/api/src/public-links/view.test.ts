import { PublicView, TableId, Workbook } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { createPublicViewCache, effectStylesOf, publicViewKey, publicViewOf } from './view.js';

const target = (id: string) => ({ kind: 'cell', id, label: id });
const node = (id: string, kind: string, config: unknown, inputs: readonly string[] = []) => ({
  id,
  kind,
  kindVersion: 1,
  inputs: inputs.map((key) => ({ key, type: 'any' })),
  outputs: [],
  config,
});
const edge = (from: string, fromPort: string, to: string, toPort: string) => ({
  from: { nodeId: from, port: fromPort },
  to: { nodeId: to, port: toPort },
});

/** Prices: "flag" (true) makes "total" bold and red; "total" has its own italic style. */
const WORKBOOK = Workbook.parse({
  id: 'wb1',
  workspaceId: 'ws1',
  name: 'Shop',
  schemaVersion: 1,
  revision: 4,
  tables: [
    {
      id: 'prices',
      name: 'Prices',
      position: { x: 10, y: 20 },
      size: { width: 400, height: 300 },
      columns: [
        { id: 'flag-col', name: 'Flag', type: 'boolean', width: 80 },
        { id: 'total-col', name: 'Total', type: 'number', width: 120, format: '0.00' },
        { id: 'paint-col', name: 'Paint', type: 'text', width: 100 },
      ],
      rows: [{ id: 'r1', height: 30, name: 'First' }],
      merges: [],
      cells: [
        { id: 'flag', rowId: 'r1', columnId: 'flag-col', value: { type: 'boolean', value: true } },
        {
          id: 'total',
          rowId: 'r1',
          columnId: 'total-col',
          value: { type: 'number', value: '42' },
          style: { italic: true, textColor: '#00FF00' },
        },
        {
          id: 'paint',
          rowId: 'r1',
          columnId: 'paint-col',
          value: { type: 'text', value: 'see https://example.com' },
          schema: {
            schemaVersion: 1,
            nodes: [
              node('when', 'cellRef', { ref: target('flag') }),
              node(
                'style',
                'setStyle',
                { target: target('total'), style: { bold: true, textColor: '#FF0000' } },
                ['when'],
              ),
            ],
            edges: [edge('when', 'value', 'style', 'when')],
          },
          settings: {
            paused: false,
            triggerOnDependencyChange: true,
            webhookTrigger: true,
            historyEnabled: true,
          },
        },
      ],
    },
    {
      id: 'other',
      name: 'Other',
      position: { x: 500, y: 0 },
      size: { width: 200, height: 200 },
      columns: [{ id: 'c', name: 'C', type: 'text', width: 100 }],
      rows: [{ id: 'r' }],
      cells: [{ id: 'o1', rowId: 'r', columnId: 'c', value: { type: 'text', value: 'hidden?' } }],
    },
  ],
});

const now = () => Date.UTC(2026, 11, 26);

describe('publicViewOf', () => {
  const styles = effectStylesOf(WORKBOOK, now);

  it('resolves effect styles with the engine', () => {
    expect(styles.get('total')).toEqual({ bold: true, textColor: '#FF0000' });
    expect(styles.has('paint')).toBe(false);
  });

  it('shows every table with values, layout and styles (effects over the cell style)', () => {
    const view = publicViewOf(WORKBOOK, null, styles);
    expect(PublicView.parse(view)).toEqual(view);
    expect(view?.name).toBe('Shop');
    expect(view?.tables.map((t) => t.id)).toEqual(['prices', 'other']);
    const [prices] = view?.tables ?? [];
    expect(prices).toMatchObject({
      position: { x: 10, y: 20 },
      size: { width: 400, height: 300 },
      rows: [{ id: 'r1', height: 30, name: 'First' }],
      merges: [],
    });
    expect(prices?.columns[1]).toEqual({
      id: 'total-col',
      name: 'Total',
      type: 'number',
      width: 120,
      format: '0.00',
    });
    expect(prices?.cells.find((c) => c.id === 'total')).toEqual({
      id: 'total',
      rowId: 'r1',
      columnId: 'total-col',
      value: { type: 'number', value: '42' },
      style: { italic: true, textColor: '#FF0000', bold: true },
    });
  });

  it('never carries schemas, settings or workbook metadata', () => {
    const text = JSON.stringify(publicViewOf(WORKBOOK, null, styles));
    for (const hidden of ['schema', 'settings', 'webhookTrigger', 'setStyle', 'ws1', 'revision']) {
      expect(text).not.toContain(hidden);
    }
    // Values stay as stored, links included (the page shows them as plain text).
    expect(text).toContain('see https://example.com');
  });

  it('shows one table for a table link, and nothing for a table that is gone', () => {
    const view = publicViewOf(WORKBOOK, TableId.parse('other'), styles);
    expect(view?.tables.map((t) => t.id)).toEqual(['other']);
    expect(JSON.stringify(view)).not.toContain('Prices');
    expect(publicViewOf(WORKBOOK, TableId.parse('gone'), styles)).toBeNull();
  });

  it('shows the cells\u2019 own styles when the graph has a cycle', () => {
    const cyclic = Workbook.parse({
      ...WORKBOOK,
      tables: [
        {
          ...WORKBOOK.tables[1],
          cells: [
            {
              id: 'a',
              rowId: 'r',
              columnId: 'c',
              value: { type: 'empty' },
              schema: {
                schemaVersion: 1,
                nodes: [node('r', 'cellRef', { ref: target('a') })],
                edges: [],
              },
            },
          ],
        },
      ],
    });
    expect(effectStylesOf(cyclic, now).size).toBe(0);
  });
});

describe('createPublicViewCache', () => {
  const view = (name: string) => ({ name, tables: [] });

  it('keeps the most recently used views up to its size', () => {
    const cache = createPublicViewCache(2);
    cache.set('a', view('A'));
    cache.set('b', view('B'));
    expect(cache.get('a')?.name).toBe('A');
    cache.set('c', view('C'));
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')?.name).toBe('A');
    expect(cache.get('c')?.name).toBe('C');
  });

  it('keys views by workbook version and table', () => {
    const base = {
      workspaceId: 'ws',
      workbookId: 'wb',
      tableId: null,
      revision: 1,
      valuesVersion: 1,
    };
    const keys = new Set([
      publicViewKey(base),
      publicViewKey({ ...base, revision: 2 }),
      publicViewKey({ ...base, valuesVersion: 2 }),
      publicViewKey({ ...base, tableId: 't' }),
      publicViewKey({ ...base, workspaceId: 'other' }),
    ]);
    expect(keys.size).toBe(5);
  });
});
