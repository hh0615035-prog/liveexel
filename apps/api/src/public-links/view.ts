// What a public view link shows (P40): the tables of a workbook (or one of them) with the values
// the server computed and the styles cells show, and nothing else. Each object is built field by
// field from the allowed fields, so schemas, cell settings, secretRefs, custom blocks, errors
// and anything added to the workbook later never reach a visitor. Effect styles are not stored:
// they are resolved here with the engine (a recompute over the stored values), once per workbook
// version, since the visitor's browser never gets the schemas to compute them. Pure apart from
// the injected clock.
import {
  maxDepth,
  maxMillis,
  maxRepeatIterations,
  maxSteps,
  type CellStyle,
  type Column,
  type PublicCell,
  type PublicTable,
  type PublicView,
  type Row,
  type Table,
  type TableId,
  type Workbook,
} from '@livetables/contracts';
import { initialEvaluationState, recomputeWorkbook } from '@livetables/engine';

/**
 * The style every setStyle effect gives a cell, by cell ID, from a recompute of the whole
 * workbook over its stored values (httpGet blocks are not run: their cells keep their stored
 * values). Empty when the workbook's graph has an error (a cycle): cells then show their own
 * style only.
 */
export const effectStylesOf = (workbook: Workbook, now: () => number): Map<string, CellStyle> => {
  const cells = workbook.tables.flatMap((table) => table.cells.map((cell) => cell.id));
  const result = recomputeWorkbook(workbook, cells, initialEvaluationState, {
    external: {},
    now: new Date(now()).toISOString(),
    limits: { maxSteps, maxDepth, maxMillis, maxRepeatIterations, clock: now },
  });
  const styles = new Map<string, CellStyle>();
  if (!result.ok) return styles;
  for (const [cellId, outcome] of Object.entries(result.styles)) {
    if (Object.keys(outcome.style).length > 0) styles.set(cellId, outcome.style);
  }
  return styles;
};

const publicColumnOf = (column: Column): Column => ({
  id: column.id,
  name: column.name,
  type: column.type,
  width: column.width,
  ...(column.format === undefined ? {} : { format: column.format }),
});

const publicRowOf = (row: Row): Row => ({
  id: row.id,
  ...(row.height === undefined ? {} : { height: row.height }),
  ...(row.name === undefined ? {} : { name: row.name }),
});

const publicTableOf = (
  table: Table,
  effectStyles: ReadonlyMap<string, CellStyle>,
): PublicTable => ({
  id: table.id,
  name: table.name,
  position: { x: table.position.x, y: table.position.y },
  size: { width: table.size.width, height: table.size.height },
  columns: table.columns.map(publicColumnOf),
  rows: table.rows.map(publicRowOf),
  cells: table.cells.map((cell): PublicCell => {
    const effect = effectStyles.get(cell.id);
    // Effect styles set properties over the cell's own style, as the app shows them.
    const style = effect === undefined ? cell.style : { ...cell.style, ...effect };
    return {
      id: cell.id,
      rowId: cell.rowId,
      columnId: cell.columnId,
      value: cell.value,
      ...(style === undefined ? {} : { style }),
    };
  }),
  ...(table.merges === undefined ? {} : { merges: table.merges.map((merge) => ({ ...merge })) }),
});

/**
 * The view of a link to `workbook`: every table (`tableId` null) or the one table; null when
 * that table no longer exists.
 */
export const publicViewOf = (
  workbook: Workbook,
  tableId: TableId | null,
  effectStyles: ReadonlyMap<string, CellStyle>,
): PublicView | null => {
  const tables =
    tableId === null ? workbook.tables : workbook.tables.filter((table) => table.id === tableId);
  if (tables.length === 0 && tableId !== null) return null;
  return {
    name: workbook.name,
    tables: tables.map((table) => publicTableOf(table, effectStyles)),
  };
};

/** Computed views by workbook version and scope, so many visitors cost one recompute. */
export interface PublicViewCache {
  readonly get: (key: string) => PublicView | undefined;
  readonly set: (key: string, view: PublicView) => void;
}

/**
 * At most `maxEntries` views, the least recently used dropped first. Keys carry the workbook's
 * revision and values version, so a changed workbook is computed again.
 */
export const createPublicViewCache = (maxEntries: number): PublicViewCache => {
  const views = new Map<string, PublicView>();
  return {
    get: (key) => {
      const view = views.get(key);
      if (view !== undefined) {
        views.delete(key);
        views.set(key, view);
      }
      return view;
    },
    set: (key, view) => {
      views.delete(key);
      views.set(key, view);
      while (views.size > maxEntries) {
        const oldest = views.keys().next();
        if (oldest.done === true) break;
        views.delete(oldest.value);
      }
    },
  };
};

/** The cache key of what a link shows: its workbook's version and the table it shows. */
export const publicViewKey = (target: {
  readonly workspaceId: string;
  readonly workbookId: string;
  readonly tableId: string | null;
  readonly revision: number;
  readonly valuesVersion: number;
}): string =>
  [
    target.workspaceId,
    target.workbookId,
    target.tableId ?? '',
    String(target.revision),
    String(target.valuesVersion),
  ].join('\u0000');
