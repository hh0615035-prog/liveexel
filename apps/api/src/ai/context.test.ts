import {
  SchemaNode,
  maxAiContextChars,
  maxAiSampleValueChars,
  maxAiSampleValuesPerColumn,
  type CellValue,
  type Workbook,
} from '@livetables/contracts';
import { SEED_WORKBOOK } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import { buildWorkbookContext, redactSample } from './context.js';

const SECRET_TEXT = 'Top secret recipe 42';

/** The seed workbook with a constant node holding a secret text and a named row. */
const withSecrets = (): Workbook => ({
  ...SEED_WORKBOOK,
  tables: SEED_WORKBOOK.tables.map((table) =>
    table.name !== 'Order'
      ? table
      : {
          ...table,
          rows: table.rows.map((row, i) => (i === 0 ? { ...row, name: 'Monday' } : row)),
          cells: table.cells.map((cell) =>
            cell.schema === undefined || cell.id !== 'order-total-1'
              ? cell
              : {
                  ...cell,
                  settings: {
                    paused: false,
                    triggerOnDependencyChange: true,
                    webhookTrigger: false,
                    historyEnabled: true,
                    schedule: { type: 'interval', seconds: 300 },
                  },
                  schema: {
                    ...cell.schema,
                    nodes: [
                      ...cell.schema.nodes,
                      SchemaNode.parse({
                        id: 'secret',
                        kindVersion: 1,
                        inputs: [],
                        outputs: [{ key: 'value', type: 'text' }],
                        kind: 'constant',
                        config: { value: { type: 'text', value: SECRET_TEXT } },
                      }),
                    ],
                  },
                },
          ),
        },
  ),
});

/** Every value string of the workbook's cells. */
const cellValueTexts = (workbook: Workbook): string[] =>
  workbook.tables.flatMap((t) =>
    t.cells.flatMap((c) => {
      switch (c.value.type) {
        case 'text':
        case 'number':
        case 'datetime':
          return [c.value.value];
        case 'currency':
          return [c.value.amount];
        default:
          return [];
      }
    }),
  );

describe('workbook context', () => {
  it('holds names, types and structure, and never a value, by default', () => {
    const workbook = withSecrets();
    const context = buildWorkbookContext(workbook, { sampleValues: false });
    const json = JSON.stringify(context);
    expect(context.sampleValues).toBe('none');
    expect(context.tables.map((t) => t.name)).toEqual(['Prices', 'Order']);
    const order = context.tables[1];
    expect(order?.columns).toEqual([
      { name: 'Item', type: 'text' },
      { name: 'Quantity', type: 'number' },
      { name: 'Line total', type: 'currency' },
    ]);
    expect(order?.namedRows).toEqual(['Monday']);
    expect(order?.computedCells[0]).toEqual({
      row: 'Monday',
      column: 'Line total',
      nodes: [
        { kind: 'cellRef', refers: 'Prices / Unit price / 1', inputs: [], outputs: ['currency'] },
        { kind: 'cellRef', refers: 'Order / Quantity / 1', inputs: [], outputs: ['number'] },
        { kind: 'math', op: 'multiply', inputs: ['currency', 'number'], outputs: ['currency'] },
        { kind: 'constant', inputs: [], outputs: ['text'] },
      ],
      edges: 2,
      schedule: 'interval',
      triggerOnDependencyChange: true,
      historyEnabled: true,
    });
    expect(json).not.toContain(SECRET_TEXT);
    expect(json).not.toContain('"config"');
    expect(json).not.toContain('"value"');
    for (const text of cellValueTexts(workbook)) {
      // Names like "Item" are metadata; the values (Coffee, 3.5, …) must not appear as strings.
      expect(json).not.toContain(`"${text}"`);
    }
    expect(json).not.toContain('Coffee');
    expect(json).not.toContain('2.75');
  });

  it('adds redacted samples only with the opt-in setting', () => {
    const context = buildWorkbookContext(withSecrets(), { sampleValues: true });
    expect(context.sampleValues).toBe('redacted');
    const prices = context.tables[0];
    expect(prices?.columns[0]?.samples).toEqual(['Aaaaaa', 'Aaa', 'Aaaa']);
    expect(prices?.columns[1]?.samples).toEqual(['9.9 USD', '9.99 USD', '9.9 USD']);
    const json = JSON.stringify(context);
    expect(json).not.toContain('Coffee');
    expect(json).not.toContain('3.5');
    expect(json).not.toContain(SECRET_TEXT);
    for (const column of context.tables.flatMap((t) => t.columns)) {
      expect(column.samples?.length ?? 0).toBeLessThanOrEqual(maxAiSampleValuesPerColumn);
    }
  });

  it('cuts large workbooks table by table and says how many tables are left out', () => {
    const order = SEED_WORKBOOK.tables.find((t) => t.name === 'Order');
    if (order === undefined) throw new Error('the seed workbook has an Order table');
    const many: Workbook = {
      ...SEED_WORKBOOK,
      tables: Array.from({ length: 400 }, (_, i) => ({ ...order, name: `Order ${String(i)}` })),
    };
    const context = buildWorkbookContext(many, { sampleValues: false });
    expect(JSON.stringify(context).length).toBeLessThanOrEqual(maxAiContextChars);
    expect(context.tables.length).toBeGreaterThan(0);
    expect(context.tables.length + context.omittedTables).toBe(400);
    expect(context.omittedTables).toBeGreaterThan(0);
  });
});

describe('redactSample', () => {
  it.each<[CellValue, string | null]>([
    [{ type: 'empty' }, null],
    [{ type: 'text', value: 'Ann Lee, ann@x.io' }, 'Aaa Aaa, aaa@a.aa'],
    [{ type: 'text', value: 'Ünïcode 日本 ٣' }, 'Aaaaaaa aa 9'],
    [{ type: 'number', value: '-12.50' }, '-99.99'],
    [{ type: 'currency', amount: '1000', currency: 'EUR' }, '9999 EUR'],
    [{ type: 'datetime', value: '2026-12-27T10:00:00Z' }, '9999-99-99A99:99:99A'],
    [{ type: 'boolean', value: true }, '<boolean>'],
    [{ type: 'json', value: { password: 'hunter2' } }, '<json>'],
    [{ type: 'array', items: [{ type: 'text', value: 'a' }] }, '<array of 1>'],
  ])('redacts %j', (value, expected) => {
    expect(redactSample(value)).toBe(expected);
  });

  it('cuts long text', () => {
    const sample = redactSample({ type: 'text', value: 'x'.repeat(500) });
    expect(sample).toBe(`${'a'.repeat(maxAiSampleValueChars)}…`);
  });
});
