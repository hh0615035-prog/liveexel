// Merging an approved draft into main (P43). Pure: the workbooks passed in are never mutated.
//
// 1. Conflicts: a cell main changed after the draft's base revision (per its operations log)
//    that the draft also changed; and any Change of the draft that no longer applies to main.
//    The draft's operations on a conflict's cells or target are held (later ones too, since they
//    may build on them); the rest apply in order, as the author made them.
// 2. Every conflict needs a resolution: keep main (drop the held operations), keep the draft
//    (rebase them onto main as it is now and apply them), or edit (keep main and give the
//    conflict's one cell a value). Resolved conflicts apply in the order of their first held
//    operation.
// 3. The merged result is checked: analyzeChange on every operation as it is applied, then the
//    final workbook's dependency graph. A merge that creates a cycle or a broken link is refused.
import type {
  CellId,
  CellValue,
  MergeConflict,
  MergeConflictCell,
  MergeResolution,
  NodeId,
  Operation,
  OperationId,
  Table,
  Workbook,
} from '@livetables/contracts';
import { analyzeChange } from '../analysis/analyze.js';
import { changedCellsOf } from '../analysis/changed-cells.js';
import { applyOperation } from '../operations/apply.js';
import { buildWorkbookGraph, indexCells, missingPart } from '../workbook/graph.js';
import type { CellLabel, MissingPart } from '../workbook/types.js';
import { cellKey, cellsTouchedBy, tableIdOf, targetKeyOf, type CellPosition } from './keys.js';
import { rebaseOperation } from './rebase.js';

export interface MergeInput {
  readonly main: Workbook;
  /** The draft's Changes, in order. */
  readonly changes: readonly { readonly operation: Operation }[];
  /** Cell keys main changed after the draft's base revision (touchedCellKeys of the log). */
  readonly mainTouched: ReadonlySet<string>;
  /** Absent: only find the conflicts (a review). Present: merge, one per conflict. */
  readonly resolutions?: readonly MergeResolution[];
  /**
   * Brings computed values up to date after cells changed (as for a draft's overlay): a Change
   * that does not apply is tried once more after settling.
   */
  readonly settle?: (workbook: Workbook, changed: readonly CellId[]) => Workbook;
  /** The ID and time of an operation the merge makes (an edited cell). */
  readonly nextIdentity: () => { readonly id: OperationId; readonly at: string };
}

/** Why the resolutions cannot be used. */
export type MergeRefusal =
  /** No conflict has this key. */
  | 'unknownConflict'
  /** Two resolutions for one conflict. */
  | 'duplicate'
  /** Keeping the draft: its operations do not apply to main any more. */
  | 'draftImpossible'
  /** Edit: the conflict has more than one cell, or its cell's row or column is gone. */
  | 'notEditable';

/** A reference the merge would break: a cell's node reads (or targets) what would be gone. */
export interface BrokenLink {
  readonly cellId: CellId;
  readonly nodeId: NodeId;
  readonly refId: CellId;
  readonly missing: MissingPart;
}

export type MergeResult =
  | {
      readonly status: 'conflicts';
      /** Main with the draft's operations that merge by themselves (computed values unsettled). */
      readonly workbook: Workbook;
      readonly unsettled: readonly CellId[];
      readonly conflicts: readonly MergeConflict[];
      /** The keys of the conflicts without a resolution. */
      readonly unresolved: readonly string[];
    }
  | {
      readonly status: 'merged';
      /** Main with the draft merged; main's revision. Cells in `unsettled` need a recompute. */
      readonly workbook: Workbook;
      readonly unsettled: readonly CellId[];
      /** The operations applied to main, in order: what the operations log records. */
      readonly operations: readonly Operation[];
    }
  | { readonly status: 'invalid'; readonly key: string; readonly reason: MergeRefusal }
  | { readonly status: 'cycle'; readonly cycle: readonly CellLabel[] }
  | { readonly status: 'brokenLinks'; readonly links: readonly BrokenLink[] };

/** Applies operations one by one, settling computed values when one does not apply. */
class Applier {
  workbook: Workbook;
  unsettled = new Set<CellId>();
  readonly broken: BrokenLink[] = [];

  constructor(
    workbook: Workbook,
    private readonly settle: MergeInput['settle'],
    private readonly analyze: boolean,
  ) {
    this.workbook = workbook;
  }

  apply(operation: Operation): boolean {
    let result = applyOperation(this.workbook, operation);
    if (!result.ok && this.settle !== undefined && this.unsettled.size > 0) {
      this.workbook = this.settle(this.workbook, [...this.unsettled]);
      this.unsettled = new Set();
      result = applyOperation(this.workbook, operation);
    }
    if (!result.ok) return false;
    if (this.analyze) this.record(operation);
    this.workbook = result.workbook;
    for (const id of changedCellsOf(operation)) this.unsettled.add(id);
    return true;
  }

  /**
   * The links analyzeChange finds broken by an operation that applies, before it is applied.
   * Cycles are checked on the final workbook (a later operation may undo an earlier one's).
   */
  private record(operation: Operation): void {
    for (const diagnostic of analyzeChange(this.workbook, operation).diagnostics) {
      if (diagnostic.code === 'BROKEN_REFERENCE') {
        this.broken.push({
          cellId: diagnostic.cellId,
          nodeId: diagnostic.nodeId,
          refId: diagnostic.ref.id,
          missing: diagnostic.missing,
        });
      }
    }
  }
}

/** Keys joined into conflicts (union-find). */
class KeySets {
  private readonly parent = new Map<string, string>();

  add(key: string): void {
    if (!this.parent.has(key)) this.parent.set(key, key);
  }

  find(key: string): string {
    let root = key;
    for (let up = this.parent.get(root); up !== undefined && up !== root;) {
      root = up;
      up = this.parent.get(root);
    }
    this.parent.set(key, root);
    return root;
  }

  union(a: string, b: string): void {
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA !== rootB) this.parent.set(rootB, rootA);
  }

  keys(): string[] {
    return [...this.parent.keys()];
  }
}

interface HeldOperation {
  readonly operation: Operation;
  readonly keys: readonly string[];
}

interface Group {
  readonly key: string;
  readonly reason: MergeConflict['reason'];
  readonly operations: readonly Operation[];
  /** Its cells, in the order the operations touch them. */
  readonly cells: readonly CellPosition[];
}

const tableNamed = (workbooks: readonly Workbook[], tableId: string): Table | undefined => {
  for (const workbook of workbooks) {
    const table = workbook.tables.find((candidate) => candidate.id === tableId);
    if (table !== undefined) return table;
  }
  return undefined;
};

const valueAt = (workbook: Workbook, position: CellPosition): CellValue | null => {
  const table = workbook.tables.find((candidate) => candidate.id === position.tableId);
  const cell = table?.cells.find(
    (candidate) => candidate.rowId === position.rowId && candidate.columnId === position.columnId,
  );
  return cell === undefined || cell.value.type === 'empty' ? null : cell.value;
};

/** Whether the position's table, row and column exist. */
const placeExists = (workbook: Workbook, position: CellPosition): boolean => {
  const table = workbook.tables.find((candidate) => candidate.id === position.tableId);
  return (
    table !== undefined &&
    table.rows.some((row) => row.id === position.rowId) &&
    table.columns.some((column) => column.id === position.columnId)
  );
};

/** The group's operations rebased and applied on `workbook`; null when they no longer apply. */
const keepDraft = (applier: Applier, group: Group): Operation[] | null => {
  const applied: Operation[] = [];
  for (const operation of group.operations) {
    const rebased = rebaseOperation(applier.workbook, operation);
    if (rebased.kind === 'noop') continue;
    if (rebased.kind === 'impossible' || !applier.apply(rebased.operation)) return null;
    applied.push(rebased.operation);
  }
  return applied;
};

const editableIn = (workbook: Workbook, group: Group): CellPosition | undefined => {
  const [only, ...rest] = group.cells;
  return only !== undefined && rest.length === 0 && placeExists(workbook, only) ? only : undefined;
};

/** A conflict as the review shows it, on `workbook` (main with what merges by itself). */
const describe = (
  workbook: Workbook,
  main: Workbook,
  group: Group,
  settle: MergeInput['settle'],
): MergeConflict => {
  const trial = new Applier(workbook, settle, false);
  const draftPossible = keepDraft(trial, group) !== null;
  const tableId = group.operations[0] === undefined ? null : tableIdOf(group.operations[0]);
  const addedTable = group.operations.find(
    (operation): operation is Extract<Operation, { kind: 'addTable' }> =>
      operation.kind === 'addTable',
  )?.table;
  const named = tableId === null ? undefined : tableNamed([workbook, main], tableId);
  const cells = group.cells.map((position): MergeConflictCell => {
    const table = tableNamed([workbook, main], position.tableId) ?? addedTable;
    const rowIndex = table?.rows.findIndex((row) => row.id === position.rowId) ?? -1;
    const row = table?.rows[rowIndex];
    return {
      ...position,
      tableName: table?.name ?? '',
      columnName: table?.columns.find((column) => column.id === position.columnId)?.name ?? '',
      rowNumber: row === undefined ? null : rowIndex + 1,
      rowName: row?.name ?? null,
      mainValue: valueAt(workbook, position),
      draftValue: draftPossible ? valueAt(trial.workbook, position) : null,
    };
  });
  return {
    key: group.key,
    reason: group.reason,
    operations: group.operations.map((operation) => operation.id),
    tableId,
    tableName: named?.name ?? addedTable?.name ?? null,
    cells,
    draftPossible,
    editable: editableIn(workbook, group) !== undefined,
  };
};

/**
 * Finds the conflicts (step 1): applies what merges by itself to `applier` and holds the rest.
 */
const findConflicts = (input: MergeInput, applier: Applier) => {
  const sets = new KeySets();
  const held = new Set<string>();
  const changedOnMain = new Set<string>();
  const positions = new Map<string, CellPosition>();
  for (const { operation } of input.changes) {
    for (const position of cellsTouchedBy(operation)) {
      const key = cellKey(position.tableId, position.rowId, position.columnId);
      if (input.mainTouched.has(key)) {
        changedOnMain.add(key);
        held.add(key);
        sets.add(key);
      }
    }
  }

  const holding: HeldOperation[] = [];
  for (const { operation } of input.changes) {
    const touched = cellsTouchedBy(operation);
    const keys = [
      targetKeyOf(operation),
      ...touched.map((p) => cellKey(p.tableId, p.rowId, p.columnId)),
    ];
    if (!keys.some((key) => held.has(key)) && applier.apply(operation)) continue;
    const [first] = keys;
    for (const key of keys) {
      sets.add(key);
      held.add(key);
      if (first !== undefined) sets.union(first, key);
    }
    touched.forEach((position, at) => {
      const key = keys[at + 1];
      if (key !== undefined && !positions.has(key)) positions.set(key, position);
    });
    holding.push({ operation, keys });
  }

  // One conflict per set of joined keys, keyed by its smallest key, in the order of its first
  // held operation.
  const members = new Map<string, string[]>();
  for (const key of sets.keys()) {
    const root = sets.find(key);
    members.set(root, [...(members.get(root) ?? []), key]);
  }
  const groups = new Map<string, { operations: Operation[]; cells: CellPosition[] }>();
  for (const { operation, keys } of holding) {
    const root = sets.find(keys[0] ?? '');
    const group = groups.get(root) ?? { operations: [], cells: [] };
    group.operations.push(operation);
    for (const key of keys) {
      const position = positions.get(key);
      if (position !== undefined && !group.cells.includes(position)) group.cells.push(position);
    }
    groups.set(root, group);
  }
  const conflicts: Group[] = [...groups].map(([root, group]) => {
    const keys = (members.get(root) ?? [root]).sort();
    return {
      key: keys[0] ?? root,
      reason: keys.some((key) => changedOnMain.has(key)) ? 'changedOnMain' : 'notApplicable',
      operations: group.operations,
      cells: group.cells,
    };
  });
  return conflicts;
};

/**
 * Merges a draft into main. Without resolutions (or with some missing), answers the conflicts
 * and main with the parts that merge by themselves; with one resolution per conflict, answers
 * the merged workbook and the operations applied, unless the merge would create a cycle or a
 * broken link.
 */
export const mergeDraft = (input: MergeInput): MergeResult => {
  const merging = input.resolutions !== undefined;
  const finder = new Applier(input.main, input.settle, false);
  const conflicts = findConflicts(input, finder);

  const byKey = new Map<string, MergeResolution>();
  for (const resolution of input.resolutions ?? []) {
    if (byKey.has(resolution.key)) {
      return { status: 'invalid', key: resolution.key, reason: 'duplicate' };
    }
    byKey.set(resolution.key, resolution);
  }
  const keys = new Set(conflicts.map((group) => group.key));
  for (const key of byKey.keys()) {
    if (!keys.has(key)) return { status: 'invalid', key, reason: 'unknownConflict' };
  }
  const unresolved = conflicts.filter((group) => !byKey.has(group.key));
  if (!merging || unresolved.length > 0) {
    return {
      status: 'conflicts',
      workbook: { ...finder.workbook, revision: input.main.revision },
      unsettled: [...finder.unsettled],
      conflicts: conflicts.map((group) =>
        describe(finder.workbook, input.main, group, input.settle),
      ),
      unresolved: unresolved.map((group) => group.key),
    };
  }

  // Step 2: every Change again from main, in the draft's order: a conflict kept as main is left
  // out, one kept as the draft is rebased where it was, an edit goes where its last Change was.
  // analyzeChange checks each operation that applies.
  const applier = new Applier(input.main, input.settle, true);
  const groupOf = new Map<Operation, Group>();
  for (const group of conflicts) {
    for (const operation of group.operations) groupOf.set(operation, group);
  }
  const applied: Operation[] = [];
  for (const { operation } of input.changes) {
    const group = groupOf.get(operation);
    const resolution = group === undefined ? undefined : byKey.get(group.key);
    if (group === undefined || resolution === undefined) {
      if (applier.apply(operation)) {
        applied.push(operation);
        continue;
      }
      // An earlier conflict kept as the draft changed what it was made on.
      const rebased = rebaseOperation(applier.workbook, operation);
      if (rebased.kind === 'noop') continue;
      if (rebased.kind === 'impossible' || !applier.apply(rebased.operation)) {
        return { status: 'invalid', key: targetKeyOf(operation), reason: 'draftImpossible' };
      }
      applied.push(rebased.operation);
      continue;
    }
    if (resolution.choice === 'main') continue;
    if (resolution.choice === 'draft') {
      const rebased = rebaseOperation(applier.workbook, operation);
      if (rebased.kind === 'noop') continue;
      if (rebased.kind === 'impossible' || !applier.apply(rebased.operation)) {
        return { status: 'invalid', key: group.key, reason: 'draftImpossible' };
      }
      applied.push(rebased.operation);
      continue;
    }
    if (group.operations.at(-1) !== operation) continue;
    const position = editableIn(applier.workbook, group);
    if (position === undefined) {
      return { status: 'invalid', key: group.key, reason: 'notEditable' };
    }
    const edit: Operation = {
      ...input.nextIdentity(),
      kind: 'setCellValue',
      cell: position,
      presence: 'existing',
      from: resolution.value,
      to: resolution.value,
    };
    const rebased = rebaseOperation(applier.workbook, edit);
    if (rebased.kind === 'noop') continue;
    if (rebased.kind === 'impossible' || !applier.apply(rebased.operation)) {
      return { status: 'invalid', key: group.key, reason: 'notEditable' };
    }
    applied.push(rebased.operation);
  }

  const final = applier.workbook;
  const graph = buildWorkbookGraph(final);
  if (!graph.ok && graph.error.code === 'CycleDetected') {
    return { status: 'cycle', cycle: graph.error.cycle };
  }
  const indexed = indexCells(final);
  if (indexed.ok) {
    const links = applier.broken.filter(
      (link) =>
        indexed.cells.get(link.cellId)?.cell.schema !== undefined &&
        missingPart(indexed.cells.get(link.refId)) !== undefined,
    );
    if (links.length > 0) return { status: 'brokenLinks', links };
  }
  return {
    status: 'merged',
    workbook: { ...final, revision: input.main.revision },
    unsettled: [...applier.unsettled],
    operations: applied,
  };
};
