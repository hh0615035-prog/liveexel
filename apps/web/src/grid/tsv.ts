// Tab-separated values as Excel and other spreadsheets put them on the clipboard: cells split by
// tabs, rows by line breaks, and a cell holding a tab, line break or quote wrapped in quotes
// (with its quotes doubled).

const NEEDS_QUOTES = /[\t\r\n"]/;

const quoted = (field: string): string =>
  NEEDS_QUOTES.test(field) ? `"${field.replaceAll('"', '""')}"` : field;

/** Rows of fields as TSV, with Windows line breaks (what Excel writes and reads). */
export const toTsv = (rows: readonly (readonly string[])[]): string =>
  rows.map((row) => row.map(quoted).join('\t')).join('\r\n');

/**
 * Rows of fields from TSV. Accepts \r\n, \n or \r line breaks and quoted fields; a final line
 * break (Excel adds one) does not make an extra row. Empty text gives no rows.
 */
export const parseTsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let index = 0;
  let fieldStart = true;

  const endField = () => {
    row.push(field);
    field = '';
    fieldStart = true;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  while (index < text.length) {
    const char = text.charAt(index);
    if (fieldStart && char === '"') {
      // A quoted field runs to the next quote that is not doubled.
      fieldStart = false;
      index += 1;
      while (index < text.length) {
        const inner = text.charAt(index);
        if (inner === '"') {
          if (text.charAt(index + 1) === '"') {
            field += '"';
            index += 2;
            continue;
          }
          index += 1;
          break;
        }
        field += inner;
        index += 1;
      }
      continue;
    }
    fieldStart = false;
    if (char === '\t') {
      endField();
      index += 1;
    } else if (char === '\r' || char === '\n') {
      endRow();
      index += char === '\r' && text.charAt(index + 1) === '\n' ? 2 : 1;
    } else {
      field += char;
      index += 1;
    }
  }
  // Text not ending in a line break has one more row; a final line break adds none.
  if (!fieldStart || row.length > 0) endRow();
  return rows;
};
