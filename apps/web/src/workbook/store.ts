// The one in-memory workbook store of the browser (Zustand). Every change goes through
// dispatch(operation), dispatchAll(operations), undo(), redo() or applyExternal(operations),
// which use the engine's applyOperation; the store's state cannot be set or changed in place any
// other way. The undo history lives only in this store, so it lasts for the session and is never
// saved.
import { Workbook, type Operation } from '@livetables/contracts';
import type { OperationError } from '@livetables/engine';
import { createStore } from 'zustand/vanilla';
import { deepFreeze } from './freeze.js';
import {
  dispatchStep,
  externalStep,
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
  /**
   * Applies operations that are not this user's new change: the server's values, or changes
   * restored from the offline queue. All or none; not undoable; not reported to
   * `onLocalChange` (they are not sent to the server again).
   */
  readonly applyExternal: (operations: readonly Operation[]) => ChangeResult;
  /**
   * Calls `listener` with the operations of every change this user makes (dispatch, undo and
   * redo), in order: what must reach the server. Returns the unsubscribe function.
   */
  readonly onLocalChange: (listener: (operations: readonly Operation[]) => void) => () => void;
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
  const localListeners = new Set<(operations: readonly Operation[]) => void>();

  const commit = (result: StepResult, local: boolean): ChangeResult => {
    // Zustand notifies subscribers only when the state is a different object.
    store.setState(deepFreeze(result.history), true);
    if (!result.ok) return { ok: false, error: deepFreeze(result.error) };
    const applied = deepFreeze(result.applied);
    if (local) for (const listener of [...localListeners]) listener(applied);
    return { ok: true, applied };
  };

  // Only these members are exposed: the Zustand store (and its setState) stays private.
  return {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    dispatch: (operation) =>
      commit(dispatchStep(store.getState(), [operation], nextIdentity), true),
    dispatchAll: (operations) =>
      commit(dispatchStep(store.getState(), operations, nextIdentity), true),
    undo: () => commit(undoStep(store.getState(), nextIdentity), true),
    redo: () => commit(redoStep(store.getState(), nextIdentity), true),
    applyExternal: (operations) => commit(externalStep(store.getState(), operations), false),
    onLocalChange: (listener) => {
      localListeners.add(listener);
      return () => {
        localListeners.delete(listener);
      };
    },
  };
};
