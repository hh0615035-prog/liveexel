// Rollback (P44): main back to an earlier state by undoing logged operations, newest first. The
// rollback is new operations (the inverses), so history is never rewritten. Each inverse is
// rebased onto the workbook as it is now (rebaseOperation): the log keeps what an operation
// changed, but values computed later may differ, so the state an inverse changes from is read
// from the current workbook. Pure: the workbook is never mutated.
import type { CellId, Operation, OperationId, Workbook } from '@livetables/contracts';
import { changedCellsOf } from '../analysis/changed-cells.js';
import { rebaseOperation } from '../merge/rebase.js';
import { applyOperation } from '../operations/apply.js';
import { inverseOf } from '../operations/invert.js';
import { sameData } from '../operations/same-data.js';
import type { OperationIdentity } from '../operations/types.js';

export interface RollbackInput {
  readonly main: Workbook;
  /** The operations to undo, oldest first (as logged after the revision to restore). */
  readonly operations: readonly Operation[];
  /** The ID and time of each inverse. */
  readonly nextIdentity: () => OperationIdentity;
}

export type RollbackOutcome =
  | {
      readonly ok: true;
      /** Main with the inverses applied (computed values not recomputed), at main's revision. */
      readonly workbook: Workbook;
      /** The inverses applied, in order: what the rollback logs. Never empty. */
      readonly operations: readonly Operation[];
      /** The cells the inverses changed. */
      readonly changed: readonly CellId[];
    }
  /** Main already is as it was: every inverse changes nothing, or together they cancel out. */
  | { readonly ok: false; readonly reason: 'nothingToUndo' }
  /** The logged operation whose inverse cannot apply to main now. */
  | { readonly ok: false; readonly reason: 'notApplicable'; readonly operationId: OperationId };

export const rollbackOperations = ({
  main,
  operations,
  nextIdentity,
}: RollbackInput): RollbackOutcome => {
  let workbook = main;
  const changed = new Set<CellId>();
  const applied: Operation[] = [];
  for (const logged of [...operations].reverse()) {
    const rebased = rebaseOperation(workbook, inverseOf(logged, nextIdentity()));
    if (rebased.kind === 'noop') continue;
    const result =
      rebased.kind === 'impossible' ? null : applyOperation(workbook, rebased.operation);
    if (result === null || !result.ok || rebased.kind !== 'operation') {
      return { ok: false, reason: 'notApplicable', operationId: logged.id };
    }
    workbook = result.workbook;
    applied.push(rebased.operation);
    for (const id of changedCellsOf(rebased.operation)) changed.add(id);
  }
  if (applied.length === 0 || sameData(workbook, main)) {
    return { ok: false, reason: 'nothingToUndo' };
  }
  return {
    ok: true,
    workbook: { ...workbook, revision: main.revision },
    operations: applied,
    changed: [...changed],
  };
};
