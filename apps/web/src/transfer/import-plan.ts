// What an imported file becomes: columns with names and types, rows of values and the problems
// found on the way, by row. Then the table that holds it, added through one operation (AGENTS.md
// invariant 16). Values only: no formula or schema is read (invariant 15).
import {
  DisplayName,
  Table,
  maxImportColumns,
  maxNameLength,
  maxRowsPerTable,
  type CellValue,
  type ColumnType,
} from '@livetables/contracts';
import type { BooleanWords } from '../grid/cell-text.js';
import { NEW_TABLE_SIZE } from '../canvas/commands.js';
import type { Point } from '../canvas/viewport.js';
import { NEW_COLUMN_WIDTH, type OperationMaker } from '../table/commands.js';
import { parseCsv, unguardCsvField, type CsvDelimiter } from './csv.js';
import {
  dateTimeOfDate,
  decimalOfStoredNumber,
  inferTextType,
  isBlank,
  readText,
  textOf,
  textReaders,
  type DecimalSeparator,
} from './values.js';

/** Something the import could not take as it is, with the line or sheet row it is on. */
export type ImportProblem =
  /** A record with more or fewer fields than the first one; it is left out. */
  | {
      readonly code: 'fieldCount';
      readonly line: number;
      readonly expected: number;
      readonly found: number;
    }
  /** A quoted field that never closes; the import stops at its line. */
  | { readonly code: 'unclosedQuote'; readonly line: number }
  /** The rows from this line on are left out: a table holds at most `max` rows. */
  | { readonly code: 'tooManyRows'; readonly line: number; readonly max: number }
  /** The file has `found` columns; the ones past `max` are left out. */
  | { readonly code: 'tooManyColumns'; readonly max: number; readonly found: number };

export interface ImportColumn {
  readonly name: string;
  readonly type: ColumnType;
}

export interface ImportPlan {
  readonly columns: readonly ImportColumn[];
  /** Each row's values, one per column. */
  readonly rows: readonly (readonly CellValue[])[];
  readonly problems: readonly ImportProblem[];
}

/** One row of a file and its line (CSV) or row number (XLSX), counted from 1. */
export interface SourceRow<Field> {
  readonly line: number;
  readonly fields: readonly Field[];
}

/** How the fields of one kind of file are read. */
export interface FieldReading<Field> {
  readonly blank: (field: Field) => boolean;
  /** A header field as a column name (before trimming). */
  readonly name: (field: Field) => string;
  /** The type for a column, from its non-blank fields. */
  readonly type: (fields: readonly Field[]) => ColumnType;
  readonly value: (field: Field, type: ColumnType) => CellValue;
}

export interface PlanOptions {
  /** Whether the first row holds the column names. */
  readonly header: boolean;
  /** Whether every row must have as many fields as the first (CSV); otherwise short rows are padded. */
  readonly strictWidth: boolean;
  /** The name of a column without one, by its number (from 1). */
  readonly defaultName: (number: number) => string;
}

/** Names made unique by a number after repeats: "Name", "Name 2", "Name 3". */
export const uniqueNames = (names: readonly string[]): string[] => {
  const taken = new Set<string>();
  return names.map((name) => {
    let candidate = name;
    for (let number = 2; taken.has(candidate); number += 1) {
      const suffix = ` ${String(number)}`;
      candidate = `${name.slice(0, maxNameLength - suffix.length)}${suffix}`;
    }
    taken.add(candidate);
    return candidate;
  });
};

/** A display name from file text: trimmed and cut to the longest name; undefined when blank. */
export const displayNameOf = (text: string): string | undefined => {
  const name = text.trim().slice(0, maxNameLength).trim();
  return DisplayName.safeParse(name).success ? name : undefined;
};

/**
 * The plan for rows read from a file. Blank rows are skipped. With a header, the first row names
 * the columns. In strict mode a row whose field count differs from the first row's is reported
 * and left out; otherwise short rows are padded. Columns past maxImportColumns and rows past
 * maxRowsPerTable are left out, and each cut is reported once.
 */
export const buildPlan = <Field>(
  source: readonly SourceRow<Field>[],
  reading: FieldReading<Field>,
  options: PlanOptions,
): ImportPlan => {
  const problems: ImportProblem[] = [];
  const filled = source.filter((row) => !row.fields.every(reading.blank));
  const first = filled[0];
  if (first === undefined) return { columns: [], rows: [], problems };
  const headerRow = options.header ? first : undefined;
  const dataRows = options.header ? filled.slice(1) : filled;
  const found = options.strictWidth
    ? first.fields.length
    : Math.max(...filled.map((row) => row.fields.length));
  const width = Math.min(found, maxImportColumns);
  if (found > maxImportColumns) {
    problems.push({ code: 'tooManyColumns', max: maxImportColumns, found });
  }

  const kept: (readonly Field[])[] = [];
  for (const row of dataRows) {
    if (options.strictWidth && row.fields.length !== found) {
      problems.push({
        code: 'fieldCount',
        line: row.line,
        expected: found,
        found: row.fields.length,
      });
      continue;
    }
    if (kept.length === maxRowsPerTable) {
      problems.push({ code: 'tooManyRows', line: row.line, max: maxRowsPerTable });
      break;
    }
    kept.push(row.fields.slice(0, width));
  }

  const columnFields = (index: number): Field[] =>
    kept.flatMap((fields) => {
      const field = fields[index];
      return field === undefined || reading.blank(field) ? [] : [field];
    });
  const names = uniqueNames(
    Array.from({ length: width }, (_, index) => {
      const field = headerRow?.fields[index];
      const name = field === undefined ? undefined : displayNameOf(reading.name(field));
      return name ?? options.defaultName(index + 1);
    }),
  );
  const columns = names.map((name, index) => ({ name, type: reading.type(columnFields(index)) }));
  const rows = kept.map((fields) =>
    columns.map((column, index): CellValue => {
      const field = fields[index];
      return field === undefined || reading.blank(field)
        ? { type: 'empty' }
        : reading.value(field, column.type);
    }),
  );
  return { columns, rows, problems };
};

// ---- CSV ---------------------------------------------------------------------------------------

export interface CsvOptions {
  readonly delimiter: CsvDelimiter;
  readonly decimal: DecimalSeparator;
  readonly header: boolean;
}

/**
 * The plan for CSV text. A field the export guarded against formulas ('=…) loses its quote again.
 * Column types are inferred from the values: a column is numbers, amounts, dates, booleans or
 * JSON when every filled field reads as one; otherwise it is text, kept as written.
 */
export const planCsv = (
  text: string,
  options: CsvOptions,
  booleans: BooleanWords,
  defaultName: (number: number) => string,
): ImportPlan => {
  const parsed = parseCsv(text, options.delimiter);
  const readers = textReaders(options.decimal, booleans);
  const source = parsed.records.map((record) => ({
    line: record.line,
    fields: record.fields.map(unguardCsvField),
  }));
  const plan = buildPlan<string>(
    source,
    {
      blank: isBlank,
      name: (field) => field,
      type: (fields) => inferTextType(fields, readers),
      value: (field, type) => readText(field, type, readers),
    },
    { header: options.header, strictWidth: true, defaultName },
  );
  return parsed.unclosedQuoteLine === undefined
    ? plan
    : {
        ...plan,
        problems: [...plan.problems, { code: 'unclosedQuote', line: parsed.unclosedQuoteLine }],
      };
};

// ---- XLSX --------------------------------------------------------------------------------------

/** A number as XLSX stores it, kept as its text so no digit is lost on the way. */
export interface StoredNumber {
  readonly number: string;
}

/** One cell as the XLSX reader gives it: text, a number, a boolean, a date, or nothing. */
export type XlsxField = string | StoredNumber | boolean | Date | null;

/** The value of an XLSX cell. A formula cell gives the result the file saved with it. */
export const xlsxValueOf = (field: XlsxField): CellValue => {
  if (field === null) return { type: 'empty' };
  if (typeof field === 'string')
    return isBlank(field) ? { type: 'empty' } : { type: 'text', value: field };
  if (typeof field === 'boolean') return { type: 'boolean', value: field };
  if (field instanceof Date) {
    const value = dateTimeOfDate(field);
    return value === undefined ? { type: 'empty' } : { type: 'datetime', value };
  }
  const value = decimalOfStoredNumber(field.number);
  return value === undefined ? { type: 'text', value: field.number } : { type: 'number', value };
};

/** The XLSX reading: a column has the one type all its values share, else it is text. */
export const XLSX_READING: FieldReading<XlsxField> = {
  blank: (field) => xlsxValueOf(field).type === 'empty',
  name: (field) => textOf(xlsxValueOf(field), 'dot'),
  type: (fields) => {
    const types = new Set(fields.map((field) => xlsxValueOf(field).type));
    const [only] = types;
    return types.size === 1 && only !== undefined && only !== 'empty' ? only : 'text';
  },
  value: (field, type) => {
    const value = xlsxValueOf(field);
    return value.type === type || value.type === 'empty'
      ? value
      : { type: 'text', value: textOf(value, 'dot') };
  },
};

/** The plan for one XLSX sheet's rows (row 1 first). */
export const planXlsx = (
  rows: readonly (readonly XlsxField[])[],
  header: boolean,
  defaultName: (number: number) => string,
): ImportPlan =>
  buildPlan(
    rows.map((fields, index) => ({ line: index + 1, fields })),
    XLSX_READING,
    { header, strictWidth: false, defaultName },
  );

// ---- the table -----------------------------------------------------------------------------------

/** The table holding an import plan: its columns, a row per row, and a cell per filled value. */
export const importedTable = (
  plan: ImportPlan,
  name: string,
  position: Point,
  maker: OperationMaker,
): Table => {
  const columns = plan.columns.map((column) => ({
    id: maker.newId(),
    name: column.name,
    type: column.type,
    width: NEW_COLUMN_WIDTH,
  }));
  const rows = plan.rows.map(() => ({ id: maker.newId() }));
  const cells = plan.rows.flatMap((values, rowIndex) =>
    values.flatMap((value, columnIndex) => {
      const row = rows[rowIndex];
      const column = columns[columnIndex];
      if (value.type === 'empty' || row === undefined || column === undefined) return [];
      return [{ id: maker.newId(), rowId: row.id, columnId: column.id, value }];
    }),
  );
  return Table.parse({
    id: maker.newId(),
    name,
    position: { x: position.x, y: position.y },
    size: NEW_TABLE_SIZE,
    columns,
    rows,
    cells,
  });
};
