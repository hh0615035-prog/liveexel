// A generated sample for the design page: 10,000 rows × 10 columns = 100,000 cells, one column
// per kind of value, computed from the position (nothing is stored until a cell is edited).
import type { CellValue, ColumnType } from '@livetables/contracts';
import type { GridColumn, GridRow } from './types.js';

export const SAMPLE_ROW_COUNT = 10_000;

const COLUMN_TYPES: readonly ColumnType[] = [
  'text',
  'number',
  'currency',
  'boolean',
  'datetime',
  'text',
  'number',
  'currency',
  'json',
  'text',
];
const WIDE = new Set<ColumnType>(['text', 'datetime', 'json']);
const HOUR_MS = 3_600_000;
const START_MS = Date.UTC(2026, 0, 1);

/** Columns A to J. */
export const SAMPLE_COLUMNS: readonly GridColumn[] = COLUMN_TYPES.map((type, index) => ({
  id: `col-${String(index)}`,
  name: String.fromCharCode(65 + index),
  type,
  width: WIDE.has(type) ? 200 : 120,
}));

export const SAMPLE_ROWS: readonly GridRow[] = Array.from(
  { length: SAMPLE_ROW_COUNT },
  (_, index) => ({
    id: `row-${String(index)}`,
  }),
);

const rowIndex = new Map(SAMPLE_ROWS.map((row, index) => [row.id, index]));
const columnIndex = new Map(SAMPLE_COLUMNS.map((column, index) => [column.id, index]));

/** The generated value at a position. */
export const sampleValue = (row: number, col: number): CellValue => {
  const n = row + 1;
  switch (col) {
    case 0:
      return { type: 'text', value: `Item ${String(n)}` };
    case 1:
      return { type: 'number', value: String((row * 37) % 1000) };
    case 2:
      return {
        type: 'currency',
        amount: `${String(row % 500)}.${String(row % 100).padStart(2, '0')}`,
        currency: 'USD',
      };
    case 3:
      return { type: 'boolean', value: row % 3 === 0 };
    case 4:
      return {
        type: 'datetime',
        value: new Date(START_MS + row * HOUR_MS).toISOString().replace('.000Z', 'Z'),
      };
    case 5:
      return row % 7 === 0
        ? { type: 'text', value: `https://example.com/items/${String(n)}` }
        : { type: 'text', value: `Note ${String(n)}` };
    case 6:
      return { type: 'number', value: String(row - SAMPLE_ROW_COUNT / 2) };
    case 7:
      return { type: 'currency', amount: `${String((row * 13) % 10_000)}.5`, currency: 'EUR' };
    case 8:
      return { type: 'json', value: { id: n, even: row % 2 === 0 } };
    default:
      // Some text a spreadsheet would read as a formula: copying it must keep it text.
      return row % 11 === 0
        ? { type: 'text', value: `=SUM(A${String(n)}:B${String(n)})` }
        : row % 5 === 0
          ? { type: 'empty' }
          : { type: 'text', value: `Text ${String(n)}` };
  }
};

/** The sample value of a cell by IDs (Empty for unknown IDs). */
export const sampleValueAt = (rowId: string, columnId: string): CellValue => {
  const row = rowIndex.get(rowId);
  const col = columnIndex.get(columnId);
  return row === undefined || col === undefined ? { type: 'empty' } : sampleValue(row, col);
};
