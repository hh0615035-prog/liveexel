// invertOperation: the operation that undoes another. Operations record the state they change
// from, so the inverse swaps `from` and `to`, turns an add into a remove (and back), and a merge
// into an unmerge (and back). Pure.
import {
  OperationId,
  UtcDateTime,
  type CellPresence,
  type Operation,
  type Workbook,
} from '@livetables/contracts';
import { applyOperation, parseOperation } from './apply.js';
import type { InvertResult, OperationIdentity } from './types.js';

const swap = <T extends { readonly from: unknown; readonly to: unknown }>(operation: T): T => ({
  ...operation,
  from: operation.to,
  to: operation.from,
});

const OPPOSITE_PRESENCE: Readonly<Record<CellPresence, CellPresence>> = {
  existing: 'existing',
  create: 'remove',
  remove: 'create',
};

/**
 * The inverse of an operation as it was recorded, without checking that it applies (unlike
 * invertOperation): for operations from a log, whose original workbook is no longer at hand.
 */
export const inverseOf = (operation: Operation, identity: OperationIdentity): Operation => {
  const { id, at } = identity;
  switch (operation.kind) {
    case 'setCellValue':
    case 'setCellSchema':
    case 'setCellSettings':
    case 'setCellStyle':
      return { ...swap(operation), id, at, presence: OPPOSITE_PRESENCE[operation.presence] };
    case 'renameTable':
    case 'moveTable':
    case 'resizeTable':
    case 'renameColumn':
    case 'changeColumnType':
    case 'setColumnWidth':
    case 'setColumnFormat':
    case 'renameRow':
    case 'setRowHeight':
    case 'setCustomBlock':
      return { ...swap(operation), id, at };
    case 'addTable':
      return { ...operation, id, at, kind: 'removeTable' };
    case 'removeTable':
      return { ...operation, id, at, kind: 'addTable' };
    case 'addColumn':
      return { ...operation, id, at, kind: 'removeColumn' };
    case 'removeColumn':
      return { ...operation, id, at, kind: 'addColumn' };
    case 'addRow':
      return { ...operation, id, at, kind: 'removeRow' };
    case 'removeRow':
      return { ...operation, id, at, kind: 'addRow' };
    case 'mergeCells':
      return { ...operation, id, at, kind: 'unmergeCells' };
    case 'unmergeCells':
      return { ...operation, id, at, kind: 'mergeCells' };
  }
};

/**
 * The inverse of `operation` on `workbook` (the workbook it applies to): applying the inverse to
 * `applyOperation(workbook, operation)` gives back `workbook`. The inverse is a new operation,
 * so its ID and timestamp come from the caller (`identity`). Fails with the same typed error as
 * applyOperation when `operation` does not apply to `workbook`.
 */
export const invertOperation = (
  workbook: Workbook,
  operation: Operation,
  identity: OperationIdentity,
): InvertResult => {
  const parsed = parseOperation(operation);
  if (!parsed.ok) return parsed;
  const id = OperationId.safeParse(identity.id);
  if (!id.success)
    return { ok: false, error: { code: 'InvalidOperation', path: ['identity', 'id'] } };
  const at = UtcDateTime.safeParse(identity.at);
  if (!at.success)
    return { ok: false, error: { code: 'InvalidOperation', path: ['identity', 'at'] } };
  const applied = applyOperation(workbook, parsed.operation);
  if (!applied.ok) return applied;
  return { ok: true, operation: inverseOf(parsed.operation, { id: id.data, at: at.data }) };
};
