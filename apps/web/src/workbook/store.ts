// The one in-memory workbook store of the browser (Zustand). Every change goes through
// dispatch(operation), dispatchAll(operations), undo() or redo(), which use the engine's
// applyOperation; the store's
// state cannot be set or changed in place any other way. The undo history lives only in this
// store, so it lasts for the session and is never saved.
import { Workbook, type Operation } from '@livetables/contracts';
import type { OperationError } from '@livetables/engine';
import { createStore } from 'zustand/vanilla';
import { deepFreeze } from './freeze.js';
import {
  dispatchStep,
  redoStep,
  startHistory,
  undoStep,
  type HistoryError,
  type IdentitySource,
  type StepResult,
  type WorkbookHistory,
} from './history.js';

export type { HistoryError, OperationError };

/** What a change did: applied (these operations), or nothing changed and why. */
export type ChangeResult =
  | { readonly ok: true; readonly applied: readonly Operation[] }
  | { readonly ok: false; readonly error: HistoryError };

export interface WorkbookStore {
  /** The current workbook and history. Frozen: changing it in place throws. */
  readonly getState: () => WorkbookHistory;
  /** The state the store was created with (Zustand's React binding reads it). */
  readonly getInitialState: () => WorkbookHistory;
  /** Calls `listener` after every change; returns the unsubscribe function. */
  readonly subscribe: (
    listener: (state: WorkbookHistory, previous: WorkbookHistory) => void,
  ) => () => void;
  /** Applies a change through the engine. One that does not apply changes nothing. */
  readonly dispatch: (operation: Operation) => ChangeResult;
  /**
   * Applies the operations of one action (such as a paste) in order, as one change that one
   * undo reverses: all of them apply, or none does.
   */
  readonly dispatchAll: (operations: readonly Operation[]) => ChangeResult;
  /** Undoes the newest change (Ctrl+Z). */
  readonly undo: () => ChangeResult;
  /** Redoes the newest undone change (Ctrl+Shift+Z). */
  readonly redo: () => ChangeResult;
}

/**
 * Creates the store holding `workbook`, which is validated by the contracts and copied (so the
 * caller's object never becomes the store's). `nextIdentity` supplies the ID and timestamp of
 * every operation the store creates (inverses for undo, redone changes).
 */
export const createWorkbookStore = (
  workbook: Workbook,
  nextIdentity: IdentitySource,
): WorkbookStore => {
  const store = createStore<WorkbookHistory>()(() =>
    deepFreeze(startHistory(Workbook.parse(workbook))),
  );

  const commit = (result: StepResult): ChangeResult => {
    // Zustand notifies subscribers only when the state is a different object.
    store.setState(deepFreeze(result.history), true);
    return result.ok
      ? { ok: true, applied: result.applied }
      : { ok: false, error: deepFreeze(result.error) };
  };

  // Only these members are exposed: the Zustand store (and its setState) stays private.
  return {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    dispatch: (operation) => commit(dispatchStep(store.getState(), [operation], nextIdentity)),
    dispatchAll: (operations) => commit(dispatchStep(store.getState(), operations, nextIdentity)),
    undo: () => commit(undoStep(store.getState(), nextIdentity)),
    redo: () => commit(redoStep(store.getState(), nextIdentity)),
  };
};
