// Copying a range as TSV and pasting TSV into the grid, as pure functions.
import {
  copyText,
  parseCellInput,
  sameValue,
  type BooleanWords,
  type CellWords,
} from './cell-text.js';
import { rangePositions, type Range } from './selection.js';
import { parseTsv, toTsv } from './tsv.js';
import type { CellEdit, GridColumn, GridRow, ValueAt } from './types.js';

/** The values of a range as TSV, row by row (what Excel and other spreadsheets read). */
export const copyRange = (
  range: Range,
  columns: readonly GridColumn[],
  rows: readonly GridRow[],
  valueAt: ValueAt,
  words: CellWords,
): string => {
  const lines: string[][] = [];
  for (let row = range.top; row <= range.bottom; row += 1) {
    const rowId = rows[row]?.id;
    if (rowId === undefined) continue;
    const line: string[] = [];
    for (let col = range.left; col <= range.right; col += 1) {
      const column = columns[col];
      if (column !== undefined) line.push(copyText(valueAt(rowId, column.id), words));
    }
    lines.push(line);
  }
  return toTsv(lines);
};

export interface PasteResult {
  /** Values that differ from what the cells hold, checked against the contracts. */
  readonly edits: readonly CellEdit[];
  /** Pasted values that do not fit their column's type (those cells are left as they are). */
  readonly skipped: number;
  /** The cells the paste covered, to select afterwards; undefined when nothing was pasted. */
  readonly area: Range | undefined;
}

/**
 * The edits for pasting `text` (TSV) into the selected range `range`. One pasted value fills the
 * whole range; a block of values starts at the range's top-left cell and is cut at the grid's
 * edges. Each value is parsed by its column's type.
 */
export const pasteEdits = (
  text: string,
  range: Range,
  columns: readonly GridColumn[],
  rows: readonly GridRow[],
  valueAt: ValueAt,
  booleans: BooleanWords,
): PasteResult => {
  const block = parseTsv(text);
  const width = Math.max(0, ...block.map((line) => line.length));
  if (block.length === 0 || width === 0) return { edits: [], skipped: 0, area: undefined };

  const single = block.length === 1 && width === 1;
  const area: Range = single
    ? range
    : {
        top: range.top,
        left: range.left,
        bottom: Math.min(range.top + block.length, rows.length) - 1,
        right: Math.min(range.left + width, columns.length) - 1,
      };

  const edits: CellEdit[] = [];
  let skipped = 0;
  for (const { row, col } of rangePositions(area)) {
    const rowId = rows[row]?.id;
    const column = columns[col];
    if (rowId === undefined || column === undefined) continue;
    const field = single ? block[0]?.[0] : block[row - area.top]?.[col - area.left];
    const parsed = parseCellInput(field ?? '', column.type, booleans);
    if (!parsed.ok) {
      skipped += 1;
      continue;
    }
    if (!sameValue(parsed.value, valueAt(rowId, column.id))) {
      edits.push({ rowId, columnId: column.id, value: parsed.value });
    }
  }
  return { edits, skipped, area };
};
