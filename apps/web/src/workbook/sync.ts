// Autosave to the server. Every change this user makes in the workbook store is queued (in memory
// and in the offline queue storage) and sent a moment after the last change, as one batch with
// the revision it was made on. The server is the authority for values: its answer's values
// replace the local ones. Without a connection the changes stay queued and are sent again later;
// a batch is always resent with its own Idempotency-Key, so the server applies it only once.
// When the server refuses (someone else saved first, or the change is not allowed), sending
// stops until the user reloads or keeps their version as a copy.
import {
  maxOperationsPerBatch,
  type CellId,
  type IdempotencyKey,
  type Operation,
  type WorkbookId,
  type WorkbookOperationsResult,
} from '@livetables/contracts';
import { changedCellsOf } from '@livetables/engine';
import { createStore } from 'zustand/vanilla';
import type { ApiResult } from '../api/client.js';
import type { ApiFailure } from '../api/failure.js';
import type { WorkbooksApi } from '../api/workbooks.js';
import type { IdentitySource } from './history.js';
import type { QueueStorage, QueuedChanges, SentBatch } from './offline-queue.js';
import type { WorkbookStore } from './store.js';

/** Where saving stands. */
export type SyncStatus =
  /** Every change is on the server. */
  | { readonly kind: 'saved' }
  /** Changes are waiting to be sent, or on their way. */
  | { readonly kind: 'saving' }
  /** The server cannot be reached: changes are kept on this device and sent again later. */
  | { readonly kind: 'offline' }
  /** The server answered with a temporary error; sending again later. */
  | { readonly kind: 'retrying'; readonly error: ApiFailure }
  /** Someone else saved first: the changes were made on an older revision. */
  | { readonly kind: 'conflict'; readonly revision: number | undefined }
  /** The server refused the changes (not allowed, invalid, or the workbook is gone). */
  | { readonly kind: 'rejected'; readonly error: ApiFailure }
  /** The session ended: sending waits until the user signs in and tries again. */
  | { readonly kind: 'paused'; readonly error: ApiFailure };

export interface SyncState {
  readonly status: SyncStatus;
  /** The server revision of the last confirmed change. */
  readonly revision: number;
  /** How many changes the server has not confirmed yet. */
  readonly pending: number;
}

/** Timers, injected so tests control time. */
export interface SyncTimers {
  readonly setTimeout: (run: () => void, millis: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}

/** The real clock's timers. */
export const browserTimers: SyncTimers = {
  setTimeout: (run, millis) => globalThis.setTimeout(run, millis),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

export interface SyncOptions {
  readonly store: WorkbookStore;
  readonly api: Pick<WorkbooksApi, 'sendOperations'>;
  readonly queue: QueueStorage;
  readonly workbookId: WorkbookId;
  /** The server revision the store's workbook (without restored changes) is at. */
  readonly revision: number;
  /** Changes restored from the offline queue, already applied to the store. */
  readonly restored?: Pick<QueuedChanges, 'sending' | 'waiting'>;
  /** IDs and timestamps of the operations that store the server's values. */
  readonly identity: IdentitySource;
  /** A new Idempotency-Key for each new batch. */
  readonly newKey: () => IdempotencyKey;
  readonly timers: SyncTimers;
  /** Quiet time after the last change before sending. */
  readonly delayMillis: number;
  /** Wait before sending again after a failure. */
  readonly retryMillis: number;
  /** Starts in this status instead (a conflict found while restoring the queue). */
  readonly initialStatus?: SyncStatus;
}

export interface WorkbookSync {
  readonly getState: () => SyncState;
  readonly getInitialState: () => SyncState;
  readonly subscribe: (listener: (state: SyncState, previous: SyncState) => void) => () => void;
  /** Sends what is waiting now (and waits for the answer). */
  readonly flush: () => Promise<void>;
  /** Sends again at once after being offline, a temporary error, or a new sign-in. */
  readonly retry: () => Promise<void>;
  /** Stops sending and listening; the queue stays stored. */
  readonly stop: () => void;
  /** Stops, and forgets the changes the server has not confirmed (reload, or kept as a copy). */
  readonly discard: () => Promise<void>;
  /** Waits until the queue storage has every change written. */
  readonly stored: () => Promise<void>;
  /**
   * Writes values the server reports (polled) into the store as server values, except into
   * cells this user changed in a batch not confirmed yet: their server value is out of date.
   */
  readonly mergeServerValues: (values: WorkbookOperationsResult['values']) => void;
}

/** The message the API sends when the revision is not the stored one. */
const REVISION_CONFLICT = 'errors.workbook.revisionConflict';
const SERVER_ERROR_STATUS = 500;
const TEMPORARY_CODES = new Set(['RATE_LIMITED', 'INTERNAL', 'UPSTREAM_FAILED']);

/** What a failed send means for the next step. */
export const classifyFailure = (result: Extract<ApiResult<unknown>, { ok: false }>): SyncStatus => {
  const { error } = result;
  if ('kind' in error) {
    if (error.kind === 'network') return { kind: 'offline' };
    return result.status >= SERVER_ERROR_STATUS
      ? { kind: 'retrying', error }
      : { kind: 'rejected', error };
  }
  if (error.code === 'CONFLICT') {
    if (error.message !== REVISION_CONFLICT) return { kind: 'retrying', error };
    const revision = error.details?.['revision'];
    return {
      kind: 'conflict',
      revision:
        typeof revision === 'number' && Number.isSafeInteger(revision) ? revision : undefined,
    };
  }
  if (error.code === 'UNAUTHENTICATED') return { kind: 'paused', error };
  if (TEMPORARY_CODES.has(error.code)) return { kind: 'retrying', error };
  return { kind: 'rejected', error };
};

/** Statuses that stop sending until the user acts. */
const isBlocking = (status: SyncStatus): boolean =>
  status.kind === 'conflict' || status.kind === 'rejected' || status.kind === 'paused';

/** The cells whose value the operations change: their server values would be out of date. */
const cellsChangedBy = (operations: readonly Operation[]): Set<CellId> =>
  new Set(operations.flatMap((operation) => changedCellsOf(operation)));

/**
 * Operations that write the server's values into the workbook, for every cell that exists, has
 * another value, and is not changed again by a change still waiting to be sent.
 */
export const serverValueOperations = (
  store: WorkbookStore,
  values: WorkbookOperationsResult['values'],
  skip: ReadonlySet<CellId>,
  identity: IdentitySource,
): Operation[] => {
  const cells = new Map(
    store
      .getState()
      .workbook.tables.flatMap((table) =>
        table.cells.map((cell) => [cell.id, { tableId: table.id, cell }] as const),
      ),
  );
  const operations: Operation[] = [];
  for (const { cellId, value } of values) {
    const place = cells.get(cellId);
    if (place === undefined || skip.has(cellId)) continue;
    if (JSON.stringify(place.cell.value) === JSON.stringify(value)) continue;
    operations.push({
      ...identity(),
      kind: 'setCellValue',
      cell: {
        tableId: place.tableId,
        cellId,
        rowId: place.cell.rowId,
        columnId: place.cell.columnId,
      },
      presence: 'existing',
      from: place.cell.value,
      to: value,
    });
  }
  return operations;
};

export const createWorkbookSync = (options: SyncOptions): WorkbookSync => {
  const { store, api, queue, workbookId, identity, newKey, timers } = options;
  let revision = options.revision;
  let sending: SentBatch | null = options.restored?.sending ?? null;
  let waiting: Operation[] = [...(options.restored?.waiting ?? [])];
  let timer: unknown;
  let inFlight: Promise<void> | undefined;
  let stopped = false;

  const pendingCount = () => (sending?.operations.length ?? 0) + waiting.length;
  const state = createStore<SyncState>()(() => ({
    status:
      options.initialStatus ?? (pendingCount() === 0 ? { kind: 'saved' } : { kind: 'saving' }),
    revision,
    pending: pendingCount(),
  }));
  const setStatus = (status: SyncStatus) => {
    state.setState({ status, revision, pending: pendingCount() }, true);
  };

  // Writes to the queue storage one at a time, always the newest queue last.
  let latest: QueuedChanges | undefined;
  let writing: Promise<void> | undefined;
  const drain = async () => {
    while (latest !== undefined) {
      const next = latest;
      latest = undefined;
      try {
        if (next.sending === null && next.waiting.length === 0) await queue.remove(workbookId);
        else await queue.save(next);
      } catch {
        // The changes are still in memory and are sent from there; only a reload would lose them.
      }
    }
    writing = undefined;
  };
  const persist = () => {
    latest = { workbookId, revision, sending, waiting: [...waiting] };
    writing ??= drain();
  };

  const clearTimer = () => {
    if (timer !== undefined) timers.clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (millis: number) => {
    clearTimer();
    timer = timers.setTimeout(() => {
      timer = undefined;
      void flush();
    }, millis);
  };

  const applyServerValues = (
    values: WorkbookOperationsResult['values'],
    skip: ReadonlySet<CellId>,
  ) => {
    const operations = serverValueOperations(store, values, skip, identity);
    if (operations.length === 0) return;
    if (store.applyExternal(operations).ok) return;
    // One value that no longer applies must not keep the others out.
    for (const operation of operations) store.applyExternal([operation]);
  };

  const send = async (batch: SentBatch): Promise<void> => {
    const result = await api.sendOperations(
      workbookId,
      { baseRevision: revision, operations: [...batch.operations] },
      batch.key,
    );
    if (stopped) return;
    if (result.ok) {
      revision = result.data.revision;
      sending = null;
      persist();
      applyServerValues(result.data.values, cellsChangedBy(waiting));
      if (waiting.length > 0) {
        setStatus({ kind: 'saving' });
        schedule(0);
      } else {
        setStatus({ kind: 'saved' });
      }
      return;
    }
    const status = classifyFailure(result);
    setStatus(status);
    if (!isBlocking(status)) schedule(options.retryMillis);
  };

  const flush = async (): Promise<void> => {
    clearTimer();
    if (inFlight !== undefined) return inFlight;
    if (stopped || isBlocking(state.getState().status)) return;
    if (sending === null) {
      if (waiting.length === 0) {
        setStatus({ kind: 'saved' });
        return;
      }
      sending = { key: newKey(), operations: waiting.slice(0, maxOperationsPerBatch) };
      waiting = waiting.slice(maxOperationsPerBatch);
      persist();
    }
    const batch = sending;
    inFlight = send(batch).finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  };

  const unsubscribe = store.onLocalChange((operations) => {
    waiting.push(...operations);
    persist();
    const { status } = state.getState();
    if (!isBlocking(status)) {
      // Offline and retrying keep their status (and timer) until the next attempt.
      if (status.kind === 'offline' || status.kind === 'retrying') {
        setStatus(status);
        return;
      }
      setStatus({ kind: 'saving' });
      schedule(options.delayMillis);
    } else {
      setStatus(status);
    }
  });

  // Restored changes are sent at once.
  if (pendingCount() > 0 && !isBlocking(state.getState().status)) schedule(0);

  const stop = () => {
    stopped = true;
    clearTimer();
    unsubscribe();
  };

  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,
    flush,
    retry: () => {
      const { status } = state.getState();
      if (status.kind === 'conflict' || status.kind === 'rejected') return Promise.resolve();
      if (status.kind === 'paused') setStatus({ kind: 'saving' });
      return flush();
    },
    stop,
    discard: async () => {
      stop();
      sending = null;
      waiting = [];
      latest = undefined;
      await (writing ?? Promise.resolve());
      try {
        await queue.remove(workbookId);
      } catch {
        // Nothing to discard from a storage that cannot be reached.
      }
    },
    stored: () => writing ?? Promise.resolve(),
    mergeServerValues: (values) => {
      if (stopped) return;
      applyServerValues(values, cellsChangedBy([...(sending?.operations ?? []), ...waiting]));
    },
  };
};
