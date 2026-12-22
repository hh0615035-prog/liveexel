// A dry run: what applying an operation would do, without changing anything.
import type { Operation, Workbook } from '@livetables/contracts';
import { applyOperation } from '../operations/apply.js';
import { recomputeWorkbook } from '../workbook/recompute.js';
import { changedCellsOf } from './changed-cells.js';
import type { DryRunContext, DryRunResult } from './types.js';

/**
 * Applies the operation to a copy of the workbook and recomputes the cells it changed and their
 * dependents, exactly as the host would. Never mutates its arguments (unchanged parts of the
 * result are shared with the input, as applyOperation shares them). Returns the operation's
 * error when it would be rejected, or the graph error when the recompute would reject the
 * result (a cycle).
 */
export const dryRun = (
  workbook: Workbook,
  operation: Operation,
  context: DryRunContext,
): DryRunResult => {
  const applied = applyOperation(workbook, operation);
  if (!applied.ok) return applied;
  const changed = changedCellsOf(operation);
  const recompute = recomputeWorkbook(
    applied.workbook,
    changed,
    context.state,
    context.environment,
  );
  if (!recompute.ok) return recompute;
  return { ok: true, workbook: applied.workbook, changed, recompute };
};
