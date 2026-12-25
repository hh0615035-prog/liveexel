// While a server workbook is open, its values are polled every valuesPollMillis: the server
// answers with the live cells whose value or errors changed since the values version this page
// has (worker runs, other people's changes). The values are merged into the store as server
// values (not undoable, and never over a change of this user's that is not sent yet); the cells'
// errors and "unavailable since" go to whoever subscribes (the evaluation view).
import type { ServerCellState, WorkbookId } from '@livetables/contracts';
import type { WorkbooksApi } from '../api/workbooks.js';
import type { SyncTimers, WorkbookSync } from './sync.js';

/** The server's state of live cells, as it arrives. */
export interface ServerCellsFeed {
  /** Calls `listener` with every cell known so far, then with each change. */
  readonly subscribe: (listener: (cells: readonly ServerCellState[]) => void) => () => void;
}

export interface ValuesPoll extends ServerCellsFeed {
  readonly stop: () => void;
}

export interface ValuesPollOptions {
  readonly api: Pick<WorkbooksApi, 'values'>;
  readonly workbookId: WorkbookId;
  readonly sync: Pick<WorkbookSync, 'mergeServerValues'>;
  readonly timers: SyncTimers;
  readonly intervalMillis: number;
}

/** Polls now, then `intervalMillis` after each answer (or failure), until stopped. */
export const startValuesPoll = (options: ValuesPollOptions): ValuesPoll => {
  const { api, workbookId, sync, timers, intervalMillis } = options;
  const known = new Map<string, ServerCellState>();
  const listeners = new Set<(cells: readonly ServerCellState[]) => void>();
  let since = 0;
  let timer: unknown;
  let stopped = false;

  const poll = async (): Promise<void> => {
    timer = undefined;
    const result = await api.values(workbookId, since);
    if (stopped) return;
    if (result.ok) {
      since = result.data.valuesVersion;
      const { cells } = result.data;
      if (cells.length > 0) {
        sync.mergeServerValues(cells.map(({ cellId, value }) => ({ cellId, value })));
        for (const cell of cells) known.set(cell.cellId, cell);
        for (const listener of listeners) listener(cells);
      }
    }
    // A failed poll (offline, signed out) is tried again on the next tick.
    timer = timers.setTimeout(() => {
      void poll();
    }, intervalMillis);
  };
  void poll();

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      if (known.size > 0) listener([...known.values()]);
      return () => {
        listeners.delete(listener);
      };
    },
    stop: () => {
      stopped = true;
      if (timer !== undefined) timers.clearTimeout(timer);
      timer = undefined;
      listeners.clear();
    },
  };
};
