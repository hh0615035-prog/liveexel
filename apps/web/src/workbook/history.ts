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

/**
 * One change that can be undone: the operations applied (one, or several made by one action,
 * such as a paste) and the ones that reverse them, in the order they are applied to undo.
 */
export interface HistoryEntry {
  readonly operations: readonly Operation[];
  readonly inverses: readonly Operation[];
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
  | OperationError
  | { readonly code: 'NothingToUndo' }
  | { readonly code: 'NothingToRedo' }
  | { readonly code: 'NothingToApply' };

export type StepResult =
  | {
      readonly ok: true;
      readonly history: WorkbookHistory;
      /** The operations that were applied (for undo and redo: the inverses, or the redone ones). */
      readonly applied: readonly Operation[];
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

type Applied =
  | { readonly ok: true; readonly workbook: Workbook }
  | { readonly ok: false; readonly error: OperationError };

/** Applies operations in order: all of them, or (when one does not apply) none. */
const applyAll = (workbook: Workbook, operations: readonly Operation[]): Applied => {
  let current = workbook;
  for (const operation of operations) {
    const applied = applyOperation(current, operation);
    if (!applied.ok) return applied;
    current = applied.workbook;
  }
  return { ok: true, workbook: current };
};

/**
 * Applies a new change made of one or more operations, as one step: all of them apply, or none
 * does. On success the change can be undone in one step, and whatever was undone before can no
 * longer be redone.
 */
export const dispatchStep = (
  history: WorkbookHistory,
  operations: readonly Operation[],
  nextIdentity: IdentitySource,
): StepResult => {
  if (operations.length === 0) return { ok: false, error: { code: 'NothingToApply' }, history };
  let workbook = history.workbook;
  const own: Operation[] = [];
  const inverses: Operation[] = [];
  for (const operation of operations) {
    const inverted = invertOperation(workbook, operation, nextIdentity());
    if (!inverted.ok) return { ok: false, error: inverted.error, history };
    const applied = applyOperation(workbook, operation);
    if (!applied.ok) return { ok: false, error: applied.error, history };
    // A private copy, so the caller changing its object later cannot change the history.
    own.push(Operation.parse(operation));
    inverses.unshift(inverted.operation);
    workbook = applied.workbook;
  }
  return {
    ok: true,
    applied: own,
    history: {
      workbook,
      undo: capped([...history.undo, { operations: own, inverses }]),
      redo: [],
    },
  };
};

/**
 * Applies operations that are not a new change of this user's (the server's values, or changes
 * restored from the offline queue), all or none. The undo and redo history stay: those changes
 * are not undone with Ctrl+Z. An undo that no longer applies afterwards clears the history then.
 */
export const externalStep = (
  history: WorkbookHistory,
  operations: readonly Operation[],
): StepResult => {
  if (operations.length === 0) return { ok: false, error: { code: 'NothingToApply' }, history };
  const applied = applyAll(history.workbook, operations);
  if (!applied.ok) return { ok: false, error: applied.error, history };
  return {
    ok: true,
    applied: operations.map((operation) => Operation.parse(operation)),
    history: { ...history, workbook: applied.workbook },
  };
};

/**
 * Undoes the newest change by applying its inverses as new operations. If they no longer
 * apply, nothing changes and the undo history is cleared, because the older entries depend on
 * this one being undone first.
 */
export const undoStep = (history: WorkbookHistory, nextIdentity: IdentitySource): StepResult => {
  const entry = history.undo.at(-1);
  if (entry === undefined) return { ok: false, error: { code: 'NothingToUndo' }, history };
  const operations = entry.inverses.map((inverse) => restamp(inverse, nextIdentity()));
  const applied = applyAll(history.workbook, operations);
  if (!applied.ok) return { ok: false, error: applied.error, history: { ...history, undo: [] } };
  return {
    ok: true,
    applied: operations,
    history: {
      workbook: applied.workbook,
      undo: history.undo.slice(0, -1),
      redo: [...history.redo, entry],
    },
  };
};

/**
 * Redoes the newest undone change by applying its operations again as new operations. If they
 * no longer apply, nothing changes and the redo history is cleared.
 */
export const redoStep = (history: WorkbookHistory, nextIdentity: IdentitySource): StepResult => {
  const entry = history.redo.at(-1);
  if (entry === undefined) return { ok: false, error: { code: 'NothingToRedo' }, history };
  const operations = entry.operations.map((operation) => restamp(operation, nextIdentity()));
  const applied = applyAll(history.workbook, operations);
  if (!applied.ok) return { ok: false, error: applied.error, history: { ...history, redo: [] } };
  return {
    ok: true,
    applied: operations,
    history: {
      workbook: applied.workbook,
      // Within the limit: every redo entry was taken off the undo history.
      undo: [...history.undo, entry],
      redo: history.redo.slice(0, -1),
    },
  };
};
