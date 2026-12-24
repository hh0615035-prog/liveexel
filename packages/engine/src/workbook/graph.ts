// One dependency graph across all tables of a workbook. A cell depends on every cell its schema
// reads (cellRef nodes, bodies included), and every target of a cell's effects (setStyle,
// sendToCell) depends on that cell, so effect edges take part in cycle detection. The graph
// must be a DAG: a cycle is reported by table and cell display names.
import type {
  Cell,
  CellId,
  CellReference,
  CellSchema,
  Column,
  CustomBlock,
  NodeId,
  Table,
  Workbook,
} from '@livetables/contracts';
import {
  createDependencyGraph,
  topologicalSort,
  type DependencyGraph,
  type GraphEdge,
} from '../graph/dependency-graph.js';
import type { CellLabel, MissingPart, WorkbookGraphError } from './types.js';

/** A cell with where it sits. */
export interface CellEntry {
  readonly cell: Cell;
  readonly table: Table;
  /** 0-based row position, or -1 when the cell's row no longer exists. */
  readonly rowIndex: number;
  /** Undefined when the cell's column no longer exists. */
  readonly column: Column | undefined;
}

/** The cells a schema reads and the cells its effects target. */
export interface SchemaLinks {
  readonly reads: readonly { readonly nodeId: NodeId; readonly ref: CellReference }[];
  readonly effects: readonly {
    readonly nodeId: NodeId;
    readonly kind: 'setStyle' | 'sendToCell';
    readonly target: CellReference;
  }[];
}

export interface WorkbookGraph {
  /**
   * Cells with a schema, the cells they read (also deleted ones) and their effect targets, with
   * every edge: reads, sendToCell and setStyle. Checked for cycles.
   */
  readonly graph: DependencyGraph<CellId>;
  /**
   * The same cells with the edges that carry values only (reads and sendToCell): what must
   * recompute when a cell changes. Styles never feed a value, so restyling reruns nothing.
   */
  readonly valueGraph: DependencyGraph<CellId>;
  /** Every graph node in topological order (valid for both graphs), ties broken by cell ID. */
  readonly order: readonly CellId[];
  /** Every listed cell by ID, including cells whose row or column was deleted. */
  readonly cells: ReadonlyMap<CellId, CellEntry>;
  /** References of every existing cell that has a schema. */
  readonly links: ReadonlyMap<CellId, SchemaLinks>;
  /** The workbook's custom blocks, which customBlock nodes expand into. */
  readonly blocks: readonly CustomBlock[];
}

export type WorkbookGraphResult =
  | { readonly ok: true; readonly graph: WorkbookGraph }
  | { readonly ok: false; readonly error: WorkbookGraphError };

/** What is gone for a reference to resolve: the cell itself, its row or its column. */
export const missingPart = (entry: CellEntry | undefined): MissingPart | undefined => {
  if (entry === undefined) return 'cell';
  if (entry.rowIndex === -1) return 'row';
  if (entry.column === undefined) return 'column';
  return undefined;
};

/**
 * Every cellRef and effect node of a schema, bodies included. Custom blocks read no cells and
 * have no effects, so their bodies add nothing. Iterative: no stack overflow.
 */
export const linksOf = (schema: CellSchema): SchemaLinks => {
  const reads: SchemaLinks['reads'][number][] = [];
  const effects: SchemaLinks['effects'][number][] = [];
  const pending: CellSchema[] = [schema];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    for (const node of current.nodes) {
      switch (node.kind) {
        case 'cellRef':
          reads.push({ nodeId: node.id, ref: node.config.ref });
          break;
        case 'setStyle':
        case 'sendToCell':
          effects.push({ nodeId: node.id, kind: node.kind, target: node.config.target });
          break;
        case 'repeat':
        case 'map':
          pending.push(node.config.body);
          break;
        default:
          break;
      }
    }
  }
  return { reads, effects };
};

/** A cell as people name it (see CellLabel). */
export const labelOf = (entry: CellEntry): CellLabel => ({
  cellId: entry.cell.id,
  tableId: entry.table.id,
  tableName: entry.table.name,
  columnId: entry.cell.columnId,
  columnName: entry.column?.name ?? '',
  rowId: entry.cell.rowId,
  rowNumber: entry.rowIndex + 1,
});

export type CellIndexResult =
  | { readonly ok: true; readonly cells: ReadonlyMap<CellId, CellEntry> }
  | {
      readonly ok: false;
      readonly error: Extract<WorkbookGraphError, { code: 'InvalidWorkbook' }>;
    };

/** Every listed cell by ID, with where it sits. Fails when a cell ID repeats. */
export const indexCells = (workbook: Workbook): CellIndexResult => {
  const cells = new Map<CellId, CellEntry>();
  for (const table of workbook.tables) {
    const rows = new Map(table.rows.map((row, index) => [row.id, index]));
    const columns = new Map(table.columns.map((column) => [column.id, column]));
    for (const cell of table.cells) {
      if (cells.has(cell.id)) {
        return {
          ok: false,
          error: { code: 'InvalidWorkbook', reason: 'duplicateCell', cellId: cell.id },
        };
      }
      cells.set(cell.id, {
        cell,
        table,
        rowIndex: rows.get(cell.rowId) ?? -1,
        column: columns.get(cell.columnId),
      });
    }
  }
  return { ok: true, cells };
};

/**
 * Builds the workbook's dependency graph. Fails when a cell ID repeats or the graph has a cycle;
 * a change that leads to either must be rejected. Cells whose row or column was deleted count
 * as deleted: their schemas do not run, and references to them are broken.
 */
export const buildWorkbookGraph = (workbook: Workbook): WorkbookGraphResult => {
  const indexed = indexCells(workbook);
  if (!indexed.ok) return indexed;
  const { cells } = indexed;

  const nodes = new Set<CellId>();
  const edges: GraphEdge<CellId>[] = [];
  const valueEdges: GraphEdge<CellId>[] = [];
  const links = new Map<CellId, SchemaLinks>();
  for (const [id, entry] of cells) {
    if (entry.cell.schema === undefined || missingPart(entry) !== undefined) continue;
    const cellLinks = linksOf(entry.cell.schema);
    links.set(id, cellLinks);
    nodes.add(id);
    // Deleted cells stay in the graph as readers' dependencies, so deleting one reaches them.
    for (const read of cellLinks.reads) {
      nodes.add(read.ref.id);
      edges.push({ from: read.ref.id, to: id });
      valueEdges.push({ from: read.ref.id, to: id });
    }
    for (const effect of cellLinks.effects) {
      const target = effect.target.id;
      // A missing target is a broken reference of this cell, not a graph node.
      if (missingPart(cells.get(target)) !== undefined) continue;
      // Styling its own cell feeds nothing back into values: not a cycle.
      if (effect.kind === 'setStyle' && target === id) continue;
      nodes.add(target);
      edges.push({ from: id, to: target });
      if (effect.kind === 'sendToCell') valueEdges.push({ from: id, to: target });
    }
  }

  const built = createDependencyGraph([...nodes], edges);
  const valueGraph = createDependencyGraph([...nodes], valueEdges);
  // Unreachable: every edge end was added to the nodes, and nodes is a set.
  if (!built.ok || !valueGraph.ok) throw new Error('buildWorkbookGraph: inconsistent graph');
  const sorted = topologicalSort(built.graph);
  if (!sorted.ok) {
    // Only existing cells (schema cells, effect targets) have incoming edges: every cycle cell
    // exists.
    const cycle = sorted.cycle.flatMap((id) => {
      const entry = cells.get(id);
      return entry === undefined ? [] : [labelOf(entry)];
    });
    return { ok: false, error: { code: 'CycleDetected', cycle } };
  }
  return {
    ok: true,
    graph: {
      graph: built.graph,
      valueGraph: valueGraph.graph,
      order: sorted.order,
      cells,
      links,
      blocks: workbook.customBlocks ?? [],
    },
  };
};
