// A draft is an overlay on main, not a copy (P41, AGENTS.md invariant 20): its author's view is
// main with the draft's Changes applied in order, by the same applyOperation as every other
// change (invariant 16). Pure: the workbooks passed in are never mutated.
import type { CellId, Operation, Workbook } from '@livetables/contracts';
import { changedCellsOf } from '../analysis/changed-cells.js';
import { applyOperation } from './apply.js';
import type { OperationError } from './types.js';

/** A Change of a draft: only its operation matters to the view. */
export interface DraftChange {
  readonly operation: Operation;
}

/** A Change left out of the view, with why it no longer applies. */
export interface SkippedChange {
  readonly operation: Operation;
  readonly error: OperationError;
}

export interface DraftOverlay {
  /** Main with the applicable Changes applied; its revision is main's. */
  readonly workbook: Workbook;
  /** The operations that applied, in order. */
  readonly applied: readonly Operation[];
  /**
   * The Changes that no longer apply, in order: main changed the same thing after the draft's
   * author made them (the `from` state no longer matches, or what they change is gone). The
   * view leaves them out instead of failing, so the author still sees the rest of the draft.
   */
  readonly skipped: readonly SkippedChange[];
  /** Cells the applied Changes changed since the last settle (all of them without `settle`). */
  readonly unsettled: readonly CellId[];
}

export interface OverlayOptions {
  /**
   * Brings computed values up to date after the cells `changed` changed (the host recomputes
   * them and their dependents). The author made each Change on a computed view, and some
   * operations carry the values they remove (removing a row carries its cells), so a Change
   * that does not apply is tried once more after settling the cells changed before it.
   */
  readonly settle?: (workbook: Workbook, changed: readonly CellId[]) => Workbook;
}

/** The author's view of a draft: `main` with the draft's `changes` applied in order. */
export const overlayDraft = (
  main: Workbook,
  changes: readonly DraftChange[],
  options: OverlayOptions = {},
): DraftOverlay => {
  let workbook = main;
  let unsettled = new Set<CellId>();
  const applied: Operation[] = [];
  const skipped: SkippedChange[] = [];
  for (const { operation } of changes) {
    let result = applyOperation(workbook, operation);
    if (!result.ok && options.settle !== undefined && unsettled.size > 0) {
      workbook = options.settle(workbook, [...unsettled]);
      unsettled = new Set();
      result = applyOperation(workbook, operation);
    }
    if (result.ok) {
      workbook = result.workbook;
      applied.push(operation);
      for (const id of changedCellsOf(operation)) unsettled.add(id);
    } else {
      skipped.push({ operation, error: result.error });
    }
  }
  return {
    workbook: { ...workbook, revision: main.revision },
    applied,
    skipped,
    unsettled: [...unsettled],
  };
};
