import type { CellValue } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import type { ExportSheet } from './export-values.js';
import { planXlsx } from './import-plan.js';
import { readXlsx, writeXlsx } from './xlsx.js';

const number = (value: string): CellValue => ({ type: 'number', value });
const text = (value: string): CellValue => ({ type: 'text', value });
const EMPTY: CellValue = { type: 'empty' };

const roundTrip = async (sheets: readonly ExportSheet[]) => {
  const blob = await writeXlsx(sheets);
  return readXlsx(await blob.arrayBuffer());
};

const columnName = (n: number) => `Column ${String(n)}`;

describe('XLSX', () => {
  it('writes values and reads the same values back', async () => {
    const read = await roundTrip([
      {
        name: 'Orders',
        header: ['Item', 'Qty', 'Paid', 'When', 'Price', 'Note'],
        rows: [
          [
            text('Tea'),
            number('12.5'),
            { type: 'boolean', value: true },
            { type: 'datetime', value: '2026-12-22T10:30:00Z' },
            { type: 'currency', amount: '3.50', currency: 'EUR' },
            text('=SUM(A1:A2)'),
          ],
          [text('Coffee'), number('-3'), { type: 'boolean', value: false }, EMPTY, EMPTY, EMPTY],
        ],
      },
    ]);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.sheets.map((sheet) => sheet.name)).toEqual(['Orders']);
    const plan = planXlsx(read.sheets[0]?.rows ?? [], true, columnName);
    expect(plan.columns).toEqual([
      { name: 'Item', type: 'text' },
      { name: 'Qty', type: 'number' },
      { name: 'Paid', type: 'boolean' },
      { name: 'When', type: 'datetime' },
      { name: 'Price', type: 'number' },
      { name: 'Note', type: 'text' },
    ]);
    expect(plan.rows).toEqual([
      [
        text('Tea'),
        number('12.5'),
        { type: 'boolean', value: true },
        { type: 'datetime', value: '2026-12-22T10:30:00Z' },
        number('3.5'),
        // Text that looks like a formula stays text: XLSX never gets a formula.
        text('=SUM(A1:A2)'),
      ],
      [text('Coffee'), number('-3'), { type: 'boolean', value: false }, EMPTY, EMPTY, EMPTY],
    ]);
    expect(plan.problems).toEqual([]);
  });

  it('writes one sheet per table, with names Excel accepts', async () => {
    const read = await roundTrip([
      { name: 'A/B', header: ['x'], rows: [[number('1')]] },
      { name: 'a b', header: ['y'], rows: [[number('2')]] },
    ]);
    expect(read.ok && read.sheets.map((sheet) => sheet.name)).toEqual(['A B', 'a b (2)']);
  });

  it('keeps a number a spreadsheet would round as text', async () => {
    const read = await roundTrip([
      { name: 'Big', header: ['n'], rows: [[number('12345678901234567890.5')]] },
    ]);
    const plan = planXlsx(read.ok ? (read.sheets[0]?.rows ?? []) : [], true, columnName);
    expect(plan.rows).toEqual([[text('12345678901234567890.5')]]);
  });

  it('refuses files that are not .xlsx workbooks', async () => {
    const notZip = new TextEncoder().encode('Item,Qty\nTea,1\n');
    expect(await readXlsx(notZip.buffer)).toEqual({ ok: false, reason: 'notXlsx' });
  });
});
