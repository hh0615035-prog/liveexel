// What the grid takes in and gives out. It is presentational: it knows columns, rows and cell
// values, never the workbook or the engine. The caller turns edits into operations.
import type { CellStyle, CellValue, ColumnType } from '@livetables/contracts';
import type { Position, Range } from './selection.js';

export interface GridColumn {
  readonly id: string;
  /** Shown in the column header (user data, shown as typed). */
  readonly name: string;
  /** What typed and pasted text is parsed as. */
  readonly type: ColumnType;
  /** Width in pixels. */
  readonly width: number;
  /** Display format (see locale-format.ts). Absent: the type's default. */
  readonly format?: string;
}

export interface GridRow {
  readonly id: string;
  /** Height in pixels. Absent: the grid's row height. */
  readonly height?: number;
  /** Shown in the row header. Absent: the row's number. */
  readonly name?: string;
}

/** A new value for one cell, already checked against the contracts. */
export interface CellEdit {
  readonly rowId: string;
  readonly columnId: string;
  readonly value: CellValue;
}

/** Reads the value of a cell; an absent cell is Empty. */
export type ValueAt = (rowId: string, columnId: string) => CellValue;

/** Reads the style layer of a cell; undefined: no style. */
export type StyleAt = (rowId: string, columnId: string) => CellStyle | undefined;

/** The selected cells (grown to whole merged cells) and the active one, by position. */
export interface GridSelection {
  readonly range: Range;
  readonly active: Position;
}
