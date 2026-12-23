import { Table, type CellValue } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import {
  MAX_FILE_NAME_LENGTH,
  MAX_SHEET_NAME_LENGTH,
  XLSX_DATE_FORMAT,
  csvOf,
  fileNameOf,
  sheetNamesOf,
  sheetOf,
  xlsxCellOf,
  xlsxRowsOf,
  type ExportSheet,
} from './export-values.js';

const number = (value: string): CellValue => ({ type: 'number', value });
const text = (value: string): CellValue => ({ type: 'text', value });

const table = Table.parse({
  id: 't1',
  name: 'Orders',
  position: { x: 0, y: 0 },
  size: { width: 100, height: 100 },
  columns: [
    { id: 'c1', name: 'Item', type: 'text', width: 100 },
    { id: 'c2', name: 'Total', type: 'number', width: 100 },
  ],
  rows: [{ id: 'r1' }, { id: 'r2' }],
  cells: [
    { id: 'x1', rowId: 'r1', columnId: 'c1', value: text('Tea') },
    { id: 'x2', rowId: 'r1', columnId: 'c2', value: number('1') },
  ],
});

describe('sheetOf', () => {
  it('takes the column names and, row by row, what each cell shows', () => {
    const shown = (rowId: string, columnId: string): CellValue =>
      columnId === 'c2' ? number(rowId === 'r1' ? '42' : '-1') : text(`${rowId}:${columnId}`);
    expect(sheetOf(table, shown)).toEqual({
      name: 'Orders',
      header: ['Item', 'Total'],
      rows: [
        [text('r1:c1'), number('42')],
        [text('r2:c1'), number('-1')],
      ],
    });
  });
});

describe('csvOf', () => {
  const sheet: ExportSheet = {
    name: 'T',
    header: ['Name', '=Total'],
    rows: [
      [text('=HYPERLINK("http://x")'), number('-12.5')],
      [text('@cmd'), { type: 'currency', amount: '3.50', currency: 'EUR' }],
      [text('+1'), { type: 'empty' }],
    ],
  };

  it('writes the header and every row, guarding fields that start a formula', () => {
    expect(csvOf(sheet, 'comma', 'dot')).toBe(
      [
        "\uFEFFName,'=Total",
        `"'=HYPERLINK(""http://x"")",'-12.5`,
        "'@cmd,3.50 EUR",
        "'+1,",
        '',
      ].join('\r\n'),
    );
  });

  it('uses the chosen delimiter and decimal separator', () => {
    expect(csvOf(sheet, 'semicolon', 'comma')).toContain("'@cmd;3,50 EUR\r\n");
    expect(csvOf(sheet, 'comma', 'comma')).toContain(`'@cmd,"3,50 EUR"\r\n`);
  });

  it('never leaves a field that starts with a formula character unguarded', () => {
    const risky = ['=', '+', '-', '@', '\t', '\r'].map((start) => text(`${start}1`));
    const csv = csvOf(
      { name: 'T', header: ['a'], rows: risky.map((value) => [value]) },
      'comma',
      'dot',
    );
    const fields = csv.slice(1).split('\r\n').slice(1, -1);
    expect(fields.map((field) => field.replace(/^"/, '').charAt(0))).toEqual(
      Array.from({ length: risky.length }, () => "'"),
    );
  });
});

describe('xlsxCellOf', () => {
  it('writes numbers, booleans and dates as such, and text as text cells', () => {
    expect(xlsxCellOf({ type: 'empty' })).toBeNull();
    expect(xlsxCellOf(number('12.50'))).toBe(12.5);
    expect(xlsxCellOf(number('12345678901234567890'))).toBe('12345678901234567890');
    expect(xlsxCellOf({ type: 'boolean', value: false })).toBe(false);
    expect(xlsxCellOf({ type: 'datetime', value: '2026-12-22T10:00:00Z' })).toEqual({
      value: new Date(Date.UTC(2026, 11, 22, 10)),
      type: Date,
      format: XLSX_DATE_FORMAT,
    });
    expect(xlsxCellOf(text('=SUM(A1:A2)'))).toEqual({ value: '=SUM(A1:A2)', type: String });
    expect(xlsxCellOf({ type: 'json', value: { a: 1 } })).toEqual({
      value: '{"a":1}',
      type: String,
    });
    expect(xlsxCellOf({ type: 'array', items: [number('1')] })).toEqual({
      value: '[1]',
      type: String,
    });
  });

  it('writes amounts as numbers with their places and currency in the format', () => {
    expect(xlsxCellOf({ type: 'currency', amount: '3.50', currency: 'EUR' })).toEqual({
      value: 3.5,
      type: Number,
      format: '#,##0.00 "EUR"',
    });
    expect(xlsxCellOf({ type: 'currency', amount: '2.5', currency: 'GBP' })).toEqual({
      value: 2.5,
      type: Number,
      format: '#,##0.0 "GBP"',
    });
    expect(xlsxCellOf({ type: 'currency', amount: '-7', currency: 'USD' })).toEqual({
      value: -7,
      type: Number,
      format: '#,##0 "USD"',
    });
    expect(xlsxCellOf({ type: 'currency', amount: '12345678901234567890', currency: 'USD' })).toBe(
      '12345678901234567890 USD',
    );
  });

  it('never writes a formula cell', () => {
    const rows = xlsxRowsOf({ name: 'T', header: ['=A'], rows: [[text('=1+1')]] });
    expect(rows).toEqual([[{ value: '=A', type: String }], [{ value: '=1+1', type: String }]]);
    expect(JSON.stringify(rows)).not.toContain('Formula');
  });
});

describe('sheetNamesOf', () => {
  it('makes names Excel accepts, unique regardless of case', () => {
    expect(
      sheetNamesOf([
        'Sales [2026]',
        'a/b\\c:d*e?f',
        "'quoted'",
        '   ',
        'Sales  2026',
        'SALES  2026',
        'x'.repeat(40),
        'x'.repeat(40),
      ]),
    ).toEqual([
      'Sales  2026',
      'a b c d e f',
      'quoted',
      'Sheet4',
      'Sales  2026 (2)',
      'SALES  2026 (3)',
      'x'.repeat(MAX_SHEET_NAME_LENGTH),
      `${'x'.repeat(MAX_SHEET_NAME_LENGTH - 4)} (2)`,
    ]);
  });
});

describe('fileNameOf', () => {
  it('replaces characters file systems refuse and never gives a blank name', () => {
    expect(fileNameOf('Q1: "Sales"/costs', 'csv')).toBe('Q1_ _Sales__costs.csv');
    expect(fileNameOf('tab\there', 'xlsx')).toBe('tab_here.xlsx');
    expect(fileNameOf(' . ', 'csv')).toBe('export.csv');
    expect(fileNameOf('..hidden.', 'csv')).toBe('hidden.csv');
    expect(fileNameOf('n'.repeat(300), 'xlsx')).toBe(`${'n'.repeat(MAX_FILE_NAME_LENGTH)}.xlsx`);
  });
});
