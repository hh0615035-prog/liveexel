// Reading and writing .xlsx files with read-excel-file and write-excel-file. Both are loaded
// only when an XLSX file is imported or exported, so the app's first load does not carry them.
// Values only: cells are read as values (a formula cell gives its saved result) and written as
// values, never as formulas (AGENTS.md invariant 15).
import type { ExportSheet } from './export-values.js';
import { sheetNamesOf, xlsxRowsOf } from './export-values.js';
import type { StoredNumber, XlsxField } from './import-plan.js';

export interface XlsxSheet {
  readonly name: string;
  readonly rows: readonly (readonly XlsxField[])[];
}

export type XlsxRead =
  | { readonly ok: true; readonly sheets: readonly XlsxSheet[] }
  /** notXlsx: not an .xlsx workbook (such as an old .xls); unreadable: a damaged one. */
  | { readonly ok: false; readonly reason: 'notXlsx' | 'unreadable' };

/** The sheets of an .xlsx file, numbers kept as the text the file stores them as. */
export const readXlsx = async (data: ArrayBuffer): Promise<XlsxRead> => {
  const { default: readXlsxFile, InvalidInputError } = await import('read-excel-file/universal');
  try {
    const sheets = await readXlsxFile<StoredNumber>(data, {
      parseNumber: (text) => ({ number: text }),
    });
    return { ok: true, sheets: sheets.map((sheet) => ({ name: sheet.sheet, rows: sheet.data })) };
  } catch (error) {
    return { ok: false, reason: error instanceof InvalidInputError ? 'notXlsx' : 'unreadable' };
  }
};

/** An .xlsx file with one sheet per export sheet, named as Excel allows. */
export const writeXlsx = async (sheets: readonly ExportSheet[]): Promise<Blob> => {
  const { default: writeXlsxFile } = await import('write-excel-file/universal');
  const names = sheetNamesOf(sheets.map((sheet) => sheet.name));
  return writeXlsxFile(
    sheets.map((sheet, index) => ({
      sheet: names[index] ?? sheet.name,
      data: xlsxRowsOf(sheet),
    })),
  ).toBlob();
};
