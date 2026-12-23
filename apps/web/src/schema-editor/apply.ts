// Applying a draft: one setCellSchema operation for the store (AGENTS.md invariant 16). Pure: it
// reads the workbook and returns a checked operation, or why there is nothing to apply.
import {
  Operation,
  type Cell,
  type CellSchema,
  type Table,
  type Workbook,
} from '@livetables/contracts';
import type { CellPosition } from '../canvas/flow.js';
import type { OperationMaker } from '../table/commands.js';
import { sameSchema, storedFormOf } from './graph.js';

/** Where a cell position is now: its table and cell (if one is stored there). */
export interface CellSite {
  readonly table: Table;
  readonly cell: Cell | undefined;
}

/** The table and cell at a position; undefined when its table, row or column is gone. */
export const siteOf = (workbook: Workbook, position: CellPosition): CellSite | undefined => {
  const table = workbook.tables.find((candidate) => candidate.id === position.tableId);
  if (
    table === undefined ||
    !table.rows.some((row) => row.id === position.rowId) ||
    !table.columns.some((column) => column.id === position.columnId)
  ) {
    return undefined;
  }
  const cell = table.cells.find(
    (candidate) => candidate.rowId === position.rowId && candidate.columnId === position.columnId,
  );
  return { table, cell };
};

/** The schema stored at a position now (null: none, or no cell). */
export const storedSchemaAt = (workbook: Workbook, position: CellPosition): CellSchema | null =>
  siteOf(workbook, position)?.cell?.schema ?? null;

/** Whether a cell holds nothing but its schema (so dropping the schema removes it). */
const onlySchema = (cell: Cell): boolean =>
  cell.value.type === 'empty' && cell.settings === undefined && cell.style === undefined;

export type ApplyPlan =
  | { readonly kind: 'operation'; readonly operation: Operation }
  /** The draft is what is stored already. */
  | { readonly kind: 'unchanged' }
  /** The cell's table, row or column was deleted. */
  | { readonly kind: 'gone' };

/**
 * The setCellSchema operation that stores `schema` at a position: it creates the cell when none
 * is stored there, and removes a cell left with nothing when the schema is dropped. An empty
 * graph drops the schema.
 */
export const applyPlan = (
  workbook: Workbook,
  position: CellPosition,
  schema: CellSchema,
  maker: OperationMaker,
): ApplyPlan => {
  const site = siteOf(workbook, position);
  if (site === undefined) return { kind: 'gone' };
  const from = site.cell?.schema ?? null;
  const to = storedFormOf(schema);
  if (sameSchema(from, to)) return { kind: 'unchanged' };
  const { cell } = site;
  const presence =
    cell === undefined ? 'create' : to === null && onlySchema(cell) ? 'remove' : 'existing';
  return {
    kind: 'operation',
    operation: Operation.parse({
      ...maker.identity(),
      kind: 'setCellSchema',
      cell: {
        tableId: position.tableId,
        cellId: cell?.id ?? maker.newId(),
        rowId: position.rowId,
        columnId: position.columnId,
      },
      presence,
      from,
      to,
    }),
  };
};

/** Whether the stored schema changed since the draft began (applying would overwrite that). */
export const changedSinceDraft = (
  workbook: Workbook,
  position: CellPosition,
  base: CellSchema | null,
): boolean => !sameSchema(storedSchemaAt(workbook, position), base);
