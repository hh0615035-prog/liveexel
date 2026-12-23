// What an export writes: each table's column names and the values its cells show (the
// evaluation's results where there are any). Values only: a schema is never written, and XLSX gets
// no formulas (AGENTS.md invariant 15).
import type { CellValue, Table } from '@livetables/contracts';
import type { Cell as XlsxCell, Row as XlsxRow } from 'write-excel-file/universal';
import { toCsv, type CsvDelimiter } from './csv.js';
import { exactNumberOf, textOf, type DecimalSeparator } from './values.js';

export interface ExportSheet {
  readonly name: string;
  readonly header: readonly string[];
  readonly rows: readonly (readonly CellValue[])[];
}

/** A table as an export sheet; `valueAt` gives what each cell shows. */
export const sheetOf = (
  table: Table,
  valueAt: (rowId: string, columnId: string) => CellValue,
): ExportSheet => ({
  name: table.name,
  header: table.columns.map((column) => column.name),
  rows: table.rows.map((row) => table.columns.map((column) => valueAt(row.id, column.id))),
});

/** A sheet as CSV: the column names, then a record per row, guarded against formulas. */
export const csvOf = (
  sheet: ExportSheet,
  delimiter: CsvDelimiter,
  decimal: DecimalSeparator,
): string =>
  toCsv(
    [sheet.header, ...sheet.rows.map((values) => values.map((value) => textOf(value, decimal)))],
    delimiter,
  );

/** Excel's date-time display format for exported dates. */
export const XLSX_DATE_FORMAT = 'yyyy-mm-dd hh:mm:ss';

/** Excel's number format for an amount: its decimal places, then the currency code. */
const amountFormat = (amount: string, currency: string): string => {
  const places = amount.split('.')[1]?.length ?? 0;
  return `#,##0${places > 0 ? `.${'0'.repeat(places)}` : ''} "${currency}"`;
};

/**
 * A value as an XLSX cell: numbers, booleans and dates as such, everything else as text. A
 * number that a spreadsheet number would change (more than about 15 digits) is written as text.
 * Text is always a text cell, so a spreadsheet never reads it as a formula.
 */
export const xlsxCellOf = (value: CellValue): XlsxCell => {
  switch (value.type) {
    case 'empty':
      return null;
    case 'number':
      return exactNumberOf(value.value) ?? value.value;
    case 'boolean':
      return value.value;
    case 'datetime':
      return { value: new Date(value.value), type: Date, format: XLSX_DATE_FORMAT };
    case 'currency': {
      const amount = exactNumberOf(value.amount);
      return amount === undefined
        ? textOf(value, 'dot')
        : { value: amount, type: Number, format: amountFormat(value.amount, value.currency) };
    }
    case 'text':
      return { value: value.value, type: String };
    case 'json':
    case 'array':
      return { value: textOf(value, 'dot'), type: String };
  }
};

/** A sheet as XLSX rows: the column names, then a row per table row. */
export const xlsxRowsOf = (sheet: ExportSheet): XlsxRow[] => [
  sheet.header.map((name): XlsxCell => ({ value: name, type: String })),
  ...sheet.rows.map((values) => values.map(xlsxCellOf)),
];

/** The longest sheet name Excel accepts. */
export const MAX_SHEET_NAME_LENGTH = 31;

/**
 * Names Excel accepts for the sheets: without []:*?/\, not starting or ending with a quote, at
 * most 31 characters, not blank, and unique (Excel ignores case).
 */
export const sheetNamesOf = (names: readonly string[]): string[] => {
  const taken = new Set<string>();
  return names.map((name, index) => {
    const clean = name
      .replace(/[[\]:*?/\\]/g, ' ')
      .replace(/^'+|'+$/g, '')
      .trim()
      .slice(0, MAX_SHEET_NAME_LENGTH)
      .trim();
    const base = clean === '' ? `Sheet${String(index + 1)}` : clean;
    let candidate = base;
    for (let number = 2; taken.has(candidate.toLowerCase()); number += 1) {
      const suffix = ` (${String(number)})`;
      candidate = `${base.slice(0, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`;
    }
    taken.add(candidate.toLowerCase());
    return candidate;
  });
};

/** The longest file name an export suggests, before its extension. */
export const MAX_FILE_NAME_LENGTH = 100;

const FORBIDDEN_IN_FILE_NAMES = '\\/:*?"<>|';
const FIRST_PRINTABLE = 0x20;

/**
 * A file name from a table or workbook name: characters file systems refuse (and control
 * characters) become underscores, dots and spaces at the ends go, and it is never blank.
 */
export const fileNameOf = (name: string, extension: 'csv' | 'xlsx'): string => {
  const base = [...name]
    .map((char) =>
      char.charCodeAt(0) < FIRST_PRINTABLE || FORBIDDEN_IN_FILE_NAMES.includes(char) ? '_' : char,
    )
    .join('')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, MAX_FILE_NAME_LENGTH);
  return `${base === '' ? 'export' : base}.${extension}`;
};
