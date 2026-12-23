// CSV as text: splitting it into records and writing records back. Fields are split by a chosen
// delimiter and records by line breaks; a field holding the delimiter, a quote or a line break is
// wrapped in quotes, with its quotes doubled (RFC 4180). Reading is lenient where it is safe and
// reports what it cannot read by the line it starts on.

export const CSV_DELIMITERS = ['comma', 'semicolon', 'tab', 'pipe'] as const;
export type CsvDelimiter = (typeof CSV_DELIMITERS)[number];

export const DELIMITER_CHARS: Readonly<Record<CsvDelimiter, string>> = {
  comma: ',',
  semicolon: ';',
  tab: '\t',
  pipe: '|',
};

/** One record of a CSV file and the line it starts on (1 = the first line). */
export interface CsvRecord {
  readonly line: number;
  readonly fields: readonly string[];
}

export interface CsvParse {
  readonly records: readonly CsvRecord[];
  /** The line of a quoted field that never closes; that record and the rest are not read. */
  readonly unclosedQuoteLine?: number;
}

const BOM = '\uFEFF';

/**
 * Records from CSV text. Accepts \r\n, \n or \r line breaks and a leading byte order mark. A
 * quote inside an unquoted field is kept as it is, and text after a closing quote joins the field.
 * Empty lines give no record; a final line break adds none.
 */
export const parseCsv = (input: string, delimiter: CsvDelimiter): CsvParse => {
  const text = input.startsWith(BOM) ? input.slice(BOM.length) : input;
  const separator = DELIMITER_CHARS[delimiter];
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let fieldStart = true;
  let line = 1;
  let recordLine = 1;
  let index = 0;

  const endField = () => {
    fields.push(field);
    field = '';
    fieldStart = true;
  };
  const endRecord = () => {
    endField();
    // An empty line is one empty field: no record.
    if (fields.length > 1 || fields[0] !== '') records.push({ line: recordLine, fields });
    fields = [];
  };

  while (index < text.length) {
    const char = text.charAt(index);
    if (fieldStart && char === '"') {
      // A quoted field runs to the next quote that is not doubled.
      fieldStart = false;
      index += 1;
      let closed = false;
      while (index < text.length) {
        const inner = text.charAt(index);
        if (inner === '"') {
          if (text.charAt(index + 1) === '"') {
            field += '"';
            index += 2;
            continue;
          }
          index += 1;
          closed = true;
          break;
        }
        if (inner === '\n' || (inner === '\r' && text.charAt(index + 1) !== '\n')) line += 1;
        field += inner;
        index += 1;
      }
      if (!closed) return { records, unclosedQuoteLine: recordLine };
      continue;
    }
    fieldStart = false;
    if (char === separator) {
      endField();
      index += 1;
    } else if (char === '\r' || char === '\n') {
      endRecord();
      index += char === '\r' && text.charAt(index + 1) === '\n' ? 2 : 1;
      line += 1;
      recordLine = line;
    } else {
      field += char;
      index += 1;
    }
  }
  // Text not ending in a line break has one more record; a final line break adds none.
  if (!fieldStart || fields.length > 0) endRecord();
  return { records };
};

/**
 * A field as CSV writes it, guarded against formula injection (AGENTS.md invariant 15): a field
 * starting with =, +, -, @, a tab or a carriage return gets a leading single quote, so a
 * spreadsheet opening the file shows it as text and never runs it. Every such field is guarded,
 * negative numbers included.
 */
export const guardCsvField = (text: string): string =>
  /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;

/** Undoes `guardCsvField`: a quote before a guarded character is dropped when reading. */
export const unguardCsvField = (text: string): string =>
  /^'[=+\-@\t\r]/.test(text) ? text.slice(1) : text;

/** A field with quotes when it needs them: it holds the delimiter, a quote or a line break. */
const quoted = (field: string, separator: string): string =>
  field.includes(separator) || /["\r\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field;

/**
 * Records as CSV text: every field guarded, quoted when needed, Windows line breaks, and a byte
 * order mark first so spreadsheets read the file as UTF-8.
 */
export const toCsv = (rows: readonly (readonly string[])[], delimiter: CsvDelimiter): string => {
  const separator = DELIMITER_CHARS[delimiter];
  const lines = rows.map((row) =>
    row.map((field) => quoted(guardCsvField(field), separator)).join(separator),
  );
  return `${BOM}${lines.join('\r\n')}\r\n`;
};
