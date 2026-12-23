// The reference picker's logic: a cell is picked by table, column (field) and row, and stored as a
// stable-ID cell reference labelled "Table.Field, row N". Names are display-only: the reference
// keeps working after a rename, and the picker shows the current names.
import {
  maxNameLength,
  type CellId,
  type CellReference,
  type PortType,
  type Workbook,
} from '@livetables/contracts';
import { cellIdAt, cellPlaces, positionLabel, type CellPosition } from '../canvas/flow.js';
import type { Translate } from '../i18n/translate.js';
import { shorten } from './describe.js';

export type PickResult =
  | { readonly ok: true; readonly ref: CellReference; readonly type: PortType }
  /** `empty`: no cell is stored there yet; `own`: the cell being edited; `gone`: no such place. */
  | { readonly ok: false; readonly problem: 'empty' | 'own' | 'gone' };

/** The reference to the cell at a position, or why there is none to store. */
export const pickAt = (
  workbook: Workbook,
  position: CellPosition,
  edited: CellId | undefined,
  t: Translate,
): PickResult => {
  const label = positionLabel(workbook, position, t);
  const table = workbook.tables.find((candidate) => candidate.id === position.tableId);
  const column = table?.columns.find((candidate) => candidate.id === position.columnId);
  if (label === undefined || column === undefined) return { ok: false, problem: 'gone' };
  const id = cellIdAt(workbook, position);
  if (id === undefined) return { ok: false, problem: 'empty' };
  if (id === edited) return { ok: false, problem: 'own' };
  return {
    ok: true,
    ref: { kind: 'cell', id, label: shorten(label, maxNameLength) },
    type: column.type,
  };
};

/** Where a referenced cell is now; undefined when it (or its row or column) is gone. */
export const positionOf = (workbook: Workbook, ref: CellReference): CellPosition | undefined => {
  const place = cellPlaces(workbook).get(ref.id);
  return place === undefined
    ? undefined
    : { tableId: place.tableId, rowId: place.rowId, columnId: place.columnId };
};

/** A reference in words, by current names; a reference whose cell is gone keeps its label. */
export const referenceText = (workbook: Workbook, ref: CellReference, t: Translate): string => {
  const position = positionOf(workbook, ref);
  const label = position === undefined ? undefined : positionLabel(workbook, position, t);
  return label ?? t('schema.reference.gone', { label: ref.label });
};

/** A position to start picking from: the reference's cell, else the first row and column. */
export const startPosition = (
  workbook: Workbook,
  ref: CellReference | undefined,
): CellPosition | undefined => {
  const current = ref === undefined ? undefined : positionOf(workbook, ref);
  if (current !== undefined) return current;
  const table = workbook.tables[0];
  const row = table?.rows[0];
  const column = table?.columns[0];
  return table === undefined || row === undefined || column === undefined
    ? undefined
    : { tableId: table.id, rowId: row.id, columnId: column.id };
};

/**
 * The position after picking another table (its first row and column), keeping the row and
 * column when they belong to it.
 */
export const withTable = (
  workbook: Workbook,
  position: CellPosition,
  tableId: string,
): CellPosition => {
  const table = workbook.tables.find((candidate) => candidate.id === tableId);
  if (table === undefined || table.id === position.tableId) return position;
  return {
    tableId: table.id,
    rowId: table.rows[0]?.id ?? '',
    columnId: table.columns[0]?.id ?? '',
  };
};
