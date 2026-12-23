// What the grid takes in and gives out. It is presentational: it knows columns, rows and cell
// values, never the workbook or the engine. The caller turns edits into operations.
import type { CellValue, ColumnType } from '@livetables/contracts';

export interface GridColumn {
  readonly id: string;
  /** Shown in the column header (user data, shown as typed). */
  readonly name: string;
  /** What typed and pasted text is parsed as. */
  readonly type: ColumnType;
  /** Width in pixels. */
  readonly width: number;
}

export interface GridRow {
  readonly id: string;
  /** Height in pixels. Absent: the grid's row height. */
  readonly height?: number;
}

/** A new value for one cell, already checked against the contracts. */
export interface CellEdit {
  readonly rowId: string;
  readonly columnId: string;
  readonly value: CellValue;
}

/** Reads the value of a cell; an absent cell is Empty. */
export type ValueAt = (rowId: string, columnId: string) => CellValue;
