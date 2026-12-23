// The workbook and its undo/redo history, changed only by pure steps that go through the
// engine's applyOperation and invertOperation (AGENTS.md invariant 16). The store holds one of
// these; nothing else changes it.
import { Operation, maxUndoOperations, type Workbook } from '@livetables/contracts';
import {
  applyOperation,
  invertOperation,
  type OperationError,
  type OperationIdentity,
} from '@livetables/engine';

/** One change that can be undone: the operation applied and the one that reverses it. */
export interface HistoryEntry {
  readonly operation: Operation;
  readonly inverse: Operation;
}

export interface WorkbookHistory {
  readonly workbook: Workbook;
  /** Changes that can be undone, oldest first. At most `maxUndoOperations`. */
  readonly undo: readonly HistoryEntry[];
  /** Undone changes that can be redone; the next one to redo is last. */
  readonly redo: readonly HistoryEntry[];
}

/** Why a step changed nothing. */
export type HistoryError =
  OperationError | { readonly code: 'NothingToUndo' } | { readonly code: 'NothingToRedo' };

export type StepResult =
  | {
      readonly ok: true;
      readonly history: WorkbookHistory;
      /** The operation that was applied (for undo and redo: the inverse, or the redone change). */
      readonly applied: Operation;
    }
  | {
      readonly ok: false;
      readonly error: HistoryError;
      /** The history to keep: unchanged, except after an undo or redo that no longer applies. */
      readonly history: WorkbookHistory;
    };

/** Supplies the ID and timestamp of each new operation. */
export type IdentitySource = () => OperationIdentity;

export const startHistory = (workbook: Workbook): WorkbookHistory => ({
  workbook,
  undo: [],
  redo: [],
});

/** Keeps the newest `maxUndoOperations` entries. */
const capped = (entries: readonly HistoryEntry[]): readonly HistoryEntry[] =>
  entries.length > maxUndoOperations ? entries.slice(-maxUndoOperations) : entries;

/** A copy of `operation` that is a new operation: its own ID and timestamp. */
const restamp = (operation: Operation, identity: OperationIdentity): Operation => ({
  ...operation,
  id: identity.id,
  at: identity.at,
});

/**
 * Applies a new change. On success it can be undone, and whatever was undone before can no
 * longer be redone. An operation that does not apply changes nothing.
 */
export const dispatchStep = (
  history: WorkbookHistory,
  operation: Operation,
  nextIdentity: IdentitySource,
): StepResult => {
  const applied = applyOperation(history.workbook, operation);
  if (!applied.ok) return { ok: false, error: applied.error, history };
  const inverted = invertOperation(history.workbook, operation, nextIdentity());
  if (!inverted.ok) return { ok: false, error: inverted.error, history };
  // A private copy, so the caller changing its object later cannot change the history.
  const own = Operation.parse(operation);
  return {
    ok: true,
    applied: own,
    history: {
      workbook: applied.workbook,
      undo: capped([...history.undo, { operation: own, inverse: inverted.operation }]),
      redo: [],
    },
  };
};

/**
 * Undoes the newest change by applying its inverse as a new operation. If the inverse no longer
 * applies, nothing changes and the undo history is cleared, because the older entries depend on
 * this one being undone first.
 */
export const undoStep = (history: WorkbookHistory, nextIdentity: IdentitySource): StepResult => {
  const entry = history.undo.at(-1);
  if (entry === undefined) return { ok: false, error: { code: 'NothingToUndo' }, history };
  const operation = restamp(entry.inverse, nextIdentity());
  const applied = applyOperation(history.workbook, operation);
  if (!applied.ok) return { ok: false, error: applied.error, history: { ...history, undo: [] } };
  return {
    ok: true,
    applied: operation,
    history: {
      workbook: applied.workbook,
      undo: history.undo.slice(0, -1),
      redo: [...history.redo, entry],
    },
  };
};

/**
 * Redoes the newest undone change by applying it again as a new operation. If it no longer
 * applies, nothing changes and the redo history is cleared.
 */
export const redoStep = (history: WorkbookHistory, nextIdentity: IdentitySource): StepResult => {
  const entry = history.redo.at(-1);
  if (entry === undefined) return { ok: false, error: { code: 'NothingToRedo' }, history };
  const operation = restamp(entry.operation, nextIdentity());
  const applied = applyOperation(history.workbook, operation);
  if (!applied.ok) return { ok: false, error: applied.error, history: { ...history, redo: [] } };
  return {
    ok: true,
    applied: operation,
    history: {
      workbook: applied.workbook,
      // Within the limit: every redo entry was taken off the undo history.
      undo: [...history.undo, entry],
      redo: history.redo.slice(0, -1),
    },
  };
};
