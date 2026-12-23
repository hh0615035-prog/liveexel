// A file the user picked for import: checked against the size cap before it is read, then held
// as CSV text or XLSX sheets so the import options can change without reading it again.
import { maxImportFileBytes } from '@livetables/contracts';
import type { BooleanWords } from '../grid/cell-text.js';
import {
  displayNameOf,
  planCsv,
  planXlsx,
  type CsvOptions,
  type ImportPlan,
} from './import-plan.js';
import { readXlsx, type XlsxRead, type XlsxSheet } from './xlsx.js';

export type ImportSource =
  | { readonly kind: 'csv'; readonly fileName: string; readonly text: string }
  | { readonly kind: 'xlsx'; readonly fileName: string; readonly sheets: readonly XlsxSheet[] };

/** Why a file cannot be imported at all. */
export type LoadFailure = 'tooLarge' | 'notXlsx' | 'unreadable';

export type LoadResult =
  | { readonly ok: true; readonly source: ImportSource }
  | { readonly ok: false; readonly reason: LoadFailure };

/** What the file picker accepts: CSV and similar text, and .xlsx workbooks. */
export const IMPORT_ACCEPT =
  '.csv,.tsv,.txt,.xlsx,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Whether a file is an .xlsx workbook (by its name); anything else is read as CSV text. */
export const isXlsxName = (fileName: string): boolean => /\.xlsx$/i.test(fileName);

/**
 * Reads a picked file: refused when larger than maxImportFileBytes (before reading it), XLSX by
 * its name, CSV as UTF-8 text otherwise. `read` reads XLSX bytes (replaceable in tests).
 */
export const loadImportFile = async (
  file: File,
  read: (data: ArrayBuffer) => Promise<XlsxRead> = readXlsx,
): Promise<LoadResult> => {
  if (file.size > maxImportFileBytes) return { ok: false, reason: 'tooLarge' };
  try {
    if (!isXlsxName(file.name)) {
      return { ok: true, source: { kind: 'csv', fileName: file.name, text: await file.text() } };
    }
    const result = await read(await file.arrayBuffer());
    return result.ok
      ? { ok: true, source: { kind: 'xlsx', fileName: file.name, sheets: result.sheets } }
      : { ok: false, reason: result.reason };
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
};

export interface ImportOptions extends CsvOptions {
  /** The XLSX sheet to import, by its index. */
  readonly sheet: number;
}

/** The import plan of a loaded file with the chosen options. */
export const planOf = (
  source: ImportSource,
  options: ImportOptions,
  booleans: BooleanWords,
  defaultName: (number: number) => string,
): ImportPlan =>
  source.kind === 'csv'
    ? planCsv(source.text, options, booleans, defaultName)
    : planXlsx(source.sheets[options.sheet]?.rows ?? [], options.header, defaultName);

/** The name a new table gets from its file: the file name without its extension. */
export const tableNameOf = (fileName: string): string | undefined =>
  displayNameOf(fileName.replace(/\.[^.]*$/, ''));
