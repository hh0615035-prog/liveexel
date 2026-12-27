// Static analysis of a change before it is applied: deterministic, nothing is evaluated. It
// compares the workbook before and after the operation and reports what the change breaks or
// loses (only what is new: problems the workbook already had are not repeated), and the cells
// that would recompute.
import type { CellId, CustomBlock, Operation, Workbook } from '@livetables/contracts';
import { compareIds } from '../graph/dependency-graph.js';
import { applyOperation } from '../operations/apply.js';
import {
  buildWorkbookGraph,
  indexCells,
  linksOf,
  missingPart,
  type CellEntry,
  type SchemaLinks,
} from '../workbook/graph.js';
import { visitOrder } from '../workbook/recompute.js';
import type { PortTypes } from '../blocks/define.js';
import { changedCellsOf } from './changed-cells.js';
import { checkSchema, type CellTypeOf, type SchemaFindings } from './schema-check.js';
import type { ChangeAnalysis, ChangeDiagnostic } from './types.js';

type Cells = ReadonlyMap<CellId, CellEntry>;
type Diagnostic<C extends ChangeDiagnostic['code']> = Extract<ChangeDiagnostic, { code: C }>;

const NO_FINDINGS: SchemaFindings = { cycles: [], mismatches: [], errors: [] };

/** The entry of a cell that exists (its row and column too), or undefined. */
const live = (cells: Cells, id: CellId): CellEntry | undefined => {
  const entry = cells.get(id);
  return missingPart(entry) === undefined ? entry : undefined;
};

/** Existing cells with a schema, sorted by ID. */
const schemaCells = (cells: Cells): CellEntry[] =>
  [...cells.values()]
    .filter((entry) => entry.cell.schema !== undefined && missingPart(entry) === undefined)
    .sort((a, b) => compareIds(a.cell.id, b.cell.id));

const typeIn =
  (cells: Cells): CellTypeOf =>
  (id) => {
    const column = live(cells, id)?.column;
    return column === undefined ? 'any' : [column.type];
  };

/**
 * The type a cellRef reads from each cell of the workbook: its column's type, or `any` when the
 * cell (or its row or column) does not exist.
 */
export const cellTypesOf = (workbook: Workbook): CellTypeOf => {
  const indexed = indexCells(workbook);
  return typeIn(indexed.ok ? indexed.cells : new Map());
};

const sameTypes = (a: PortTypes, b: PortTypes): boolean =>
  a === 'any' || b === 'any' ? a === b : a.join() === b.join();

const keyOf = (parts: readonly unknown[]): string => JSON.stringify(parts);

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Every reference of a schema's links: what it reads and its effect targets. */
const referencesOf = (links: SchemaLinks) => [
  ...links.reads.map(({ nodeId, ref }) => ({ nodeId, ref, via: 'cellRef' as const })),
  ...links.effects.map(({ nodeId, kind, target }) => ({ nodeId, ref: target, via: kind })),
];

class Analysis {
  readonly before: Cells;
  readonly after: Cells;
  readonly diagnostics: ChangeDiagnostic[] = [];

  constructor(
    before: Cells,
    after: Cells,
    readonly blocksBefore: readonly CustomBlock[],
    readonly blocksAfter: readonly CustomBlock[],
  ) {
    this.before = before;
    this.after = after;
  }

  /** Schema cycles and type mismatches of cells whose schema or read types changed. */
  schemaFindings(): void {
    const cycles: Diagnostic<'SCHEMA_CYCLE'>[] = [];
    const mismatches: Diagnostic<'TYPE_MISMATCH'>[] = [];
    const typeBefore = typeIn(this.before);
    const typeAfter = typeIn(this.after);
    for (const entry of schemaCells(this.after)) {
      const id = entry.cell.id;
      const { schema } = entry.cell;
      if (schema === undefined) continue;
      const earlier = live(this.before, id)?.cell.schema;
      const unchanged =
        earlier === schema &&
        linksOf(schema).reads.every(({ ref }) => sameTypes(typeBefore(ref.id), typeAfter(ref.id)));
      if (unchanged) continue;

      const old =
        earlier === undefined ? NO_FINDINGS : checkSchema(earlier, typeBefore, this.blocksBefore);
      const now = checkSchema(schema, typeAfter, this.blocksAfter);
      const oldCycles = new Set(old.cycles.map((c) => keyOf([c.path, c.cycle])));
      for (const { path, cycle } of now.cycles) {
        if (oldCycles.has(keyOf([path, cycle]))) continue;
        cycles.push({ severity: 'warning', code: 'SCHEMA_CYCLE', cellId: id, path, cycle });
      }
      const mismatchKey = (m: (typeof now.mismatches)[number]) =>
        keyOf([m.path, m.from, m.to, m.produced, m.accepted]);
      const oldMismatches = new Set(old.mismatches.map(mismatchKey));
      for (const mismatch of now.mismatches) {
        if (oldMismatches.has(mismatchKey(mismatch))) continue;
        mismatches.push({ severity: 'warning', code: 'TYPE_MISMATCH', cellId: id, ...mismatch });
      }
    }
    this.diagnostics.push(...cycles, ...mismatches);
  }

  /** References that resolve no longer, or that a new or changed schema adds already broken. */
  brokenReferences(): void {
    for (const entry of schemaCells(this.after)) {
      const id = entry.cell.id;
      const { schema } = entry.cell;
      if (schema === undefined) continue;
      let known: Set<string> | undefined;
      for (const { nodeId, ref, via } of referencesOf(linksOf(schema))) {
        const missing = missingPart(this.after.get(ref.id));
        if (missing === undefined) continue;
        known ??= this.brokenBefore(id);
        if (known.has(keyOf([nodeId, via, ref.id, missing]))) continue;
        this.diagnostics.push({
          severity: 'warning',
          code: 'BROKEN_REFERENCE',
          cellId: id,
          nodeId,
          via,
          ref,
          missing,
        });
      }
    }
  }

  /** The broken references a cell already had before the change. */
  brokenBefore(id: CellId): Set<string> {
    const schema = live(this.before, id)?.cell.schema;
    if (schema === undefined) return new Set();
    return new Set(
      referencesOf(linksOf(schema)).flatMap(({ nodeId, ref, via }) => {
        const missing = missingPart(this.before.get(ref.id));
        return missing === undefined ? [] : [keyOf([nodeId, via, ref.id, missing])];
      }),
    );
  }

  /** Computed cells whose last good value the change deletes or overwrites. */
  lostValues(changed: readonly CellId[]): void {
    let receivers: Set<CellId> | undefined;
    const computed = (entry: CellEntry): boolean => {
      if (entry.cell.schema !== undefined) return true;
      receivers ??= this.receiversBefore();
      return receivers.has(entry.cell.id);
    };
    for (const id of changed) {
      const entry = live(this.before, id);
      if (entry === undefined || entry.cell.value.type === 'empty') continue;
      const { value } = entry.cell;
      const next = live(this.after, id);
      if (next === undefined) {
        if (computed(entry)) {
          this.diagnostics.push({
            severity: 'warning',
            code: 'LAST_GOOD_VALUE_LOST',
            cellId: id,
            reason: 'deleted',
            value,
          });
        }
      } else if (entry.cell.schema !== undefined && !sameJson(next.cell.value, value)) {
        // Only setCellValue changes a stored value that stays. A sendToCell receiver gets its
        // sent value back when it recomputes: nothing is lost.
        this.diagnostics.push({
          severity: 'warning',
          code: 'LAST_GOOD_VALUE_LOST',
          cellId: id,
          reason: 'overwritten',
          value,
        });
      }
    }
  }

  /** Cells some existing schema sends values to, before the change. */
  receiversBefore(): Set<CellId> {
    const receivers = new Set<CellId>();
    for (const entry of schemaCells(this.before)) {
      if (entry.cell.schema === undefined) continue;
      for (const effect of linksOf(entry.cell.schema).effects) {
        if (effect.kind === 'sendToCell') receivers.add(effect.target.id);
      }
    }
    return receivers;
  }
}

/**
 * The analysis finds diagnostics in the order of DIAGNOSTIC_CODES (errors, then warnings, then
 * info), and within a code by cell ID, then node order: no sorting is needed.
 */
const finish = (diagnostics: readonly ChangeDiagnostic[]): ChangeAnalysis => {
  return { canApply: diagnostics.every((d) => d.severity !== 'error'), diagnostics };
};

/** Whether the workbook before the change already had exactly this cycle. */
const hadCycle = (workbook: Workbook, cycle: readonly CellId[]): boolean => {
  const built = buildWorkbookGraph(workbook);
  return (
    !built.ok &&
    built.error.code === 'CycleDetected' &&
    built.error.cycle.map((label) => label.cellId).join('\u0000') === cycle.join('\u0000')
  );
};

/**
 * Analyzes an operation without applying it. Deterministic: the same workbook and operation
 * always give the same diagnostics, in the same order. Never mutates its arguments. Reports:
 * - OPERATION_REJECTED (error): applyOperation would reject it; nothing else is reported;
 * - INVALID_WORKBOOK (error): the result would list a cell ID twice; nothing else is reported;
 * - WORKBOOK_CYCLE (error): the workbook's dependency graph would have a cycle;
 * - SCHEMA_CYCLE (warning): a new cycle inside a cell's schema (or one of its bodies);
 * - BROKEN_REFERENCE (warning): a reference to a cell, row or column that would not exist;
 * - TYPE_MISMATCH (warning): a new edge between ports with no type in common, with the convert
 *   block to insert when one fits;
 * - LAST_GOOD_VALUE_LOST (warning): a computed cell's value that would be deleted or overwritten;
 * - AFFECTED_CELLS (info): the cells that would recompute, in recompute order (when the graph
 *   has no cycle).
 */
export const analyzeChange = (workbook: Workbook, operation: Operation): ChangeAnalysis => {
  const applied = applyOperation(workbook, operation);
  if (!applied.ok) {
    return finish([{ severity: 'error', code: 'OPERATION_REJECTED', error: applied.error }]);
  }
  const after = indexCells(applied.workbook);
  if (!after.ok) {
    return finish([{ severity: 'error', code: 'INVALID_WORKBOOK', error: after.error }]);
  }
  const before = indexCells(workbook);
  const analysis = new Analysis(
    before.ok ? before.cells : new Map(),
    after.cells,
    workbook.customBlocks ?? [],
    applied.workbook.customBlocks ?? [],
  );
  const changed = changedCellsOf(operation);

  const graph = buildWorkbookGraph(applied.workbook);
  if (!graph.ok) {
    // indexCells succeeded on the same workbook, so the only graph error left is a cycle.
    if (graph.error.code === 'CycleDetected') {
      const { cycle } = graph.error;
      analysis.diagnostics.push({
        severity: 'error',
        code: 'WORKBOOK_CYCLE',
        cycle,
        introduced: !hadCycle(
          workbook,
          cycle.map((label) => label.cellId),
        ),
      });
    }
  }
  analysis.schemaFindings();
  analysis.brokenReferences();
  analysis.lostValues(changed);
  if (graph.ok) {
    const cells = visitOrder(graph.graph, changed).filter(
      (id) => live(after.cells, id) !== undefined,
    );
    analysis.diagnostics.push({ severity: 'info', code: 'AFFECTED_CELLS', cells });
  }
  return finish(analysis.diagnostics);
};
