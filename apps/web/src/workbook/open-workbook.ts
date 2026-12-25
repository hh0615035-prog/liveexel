// Opens a workbook from the server, with the changes this browser still had queued for it (edits
// made offline, or not confirmed before the page closed), and starts autosaving it.
import type { IdempotencyKey, WorkbookId } from '@livetables/contracts';
import type { ApiFailure } from '../api/failure.js';
import type { WorkbooksApi } from '../api/workbooks.js';
import type { IdentitySource } from './history.js';
import { isEmptyQueue, readQueue, type QueueStorage, type QueuedChanges } from './offline-queue.js';
import { createWorkbookStore, type WorkbookStore } from './store.js';
import { createWorkbookSync, type SyncTimers, type WorkbookSync } from './sync.js';

export interface OpenWorkbookOptions {
  readonly api: Pick<WorkbooksApi, 'get' | 'sendOperations'>;
  readonly queue: QueueStorage;
  readonly workbookId: WorkbookId;
  /** IDs and timestamps of the operations the store and the sync create. */
  readonly identity: IdentitySource;
  readonly newKey: () => IdempotencyKey;
  readonly timers: SyncTimers;
  readonly delayMillis: number;
  readonly retryMillis: number;
}

export type OpenResult =
  | { readonly kind: 'opened'; readonly store: WorkbookStore; readonly sync: WorkbookSync }
  | { readonly kind: 'failed'; readonly error: ApiFailure };

const storedQueue = async (
  queue: QueueStorage,
  workbookId: WorkbookId,
): Promise<QueuedChanges | undefined> => {
  try {
    return readQueue(await queue.load(workbookId), workbookId);
  } catch {
    return undefined;
  }
};

/**
 * Loads the workbook and its queued changes:
 * 1. A batch that was sent but never answered is sent again with its own key first: the server
 *    applies it once (or answers with what it did the first time).
 * 2. The workbook comes from the server, with the server's values.
 * 3. The changes still queued are applied on top and sent, based on the revision they were made
 *    on: if someone else saved since, that is a conflict, and the user decides.
 */
export const openServerWorkbook = async (options: OpenWorkbookOptions): Promise<OpenResult> => {
  const { api, queue, workbookId } = options;
  let queued = await storedQueue(queue, workbookId);

  if (queued?.sending != null) {
    const { sending } = queued;
    const resent = await api.sendOperations(
      workbookId,
      { baseRevision: queued.revision, operations: [...sending.operations] },
      sending.key,
    );
    if (resent.ok) queued = { ...queued, revision: resent.data.revision, sending: null };
  }

  const loaded = await api.get(workbookId);
  if (!loaded.ok) return { kind: 'failed', error: loaded.error };
  const { workbook } = loaded.data;
  const store = createWorkbookStore(workbook, options.identity);
  const common = {
    store,
    api,
    queue,
    workbookId,
    identity: options.identity,
    newKey: options.newKey,
    timers: options.timers,
    delayMillis: options.delayMillis,
    retryMillis: options.retryMillis,
  };

  if (queued === undefined || isEmptyQueue(queued)) {
    if (queued !== undefined) await queue.remove(workbookId).catch(() => undefined);
    return {
      kind: 'opened',
      store,
      sync: createWorkbookSync({ ...common, revision: workbook.revision }),
    };
  }

  const pending = [...(queued.sending?.operations ?? []), ...queued.waiting];
  const restored = store.applyExternal(pending);
  // Those that still apply stay visible, so "Keep my version as a copy" keeps as much as it can.
  if (!restored.ok) for (const operation of pending) store.applyExternal([operation]);
  const sync = createWorkbookSync({
    ...common,
    revision: queued.revision,
    restored: { sending: queued.sending, waiting: queued.waiting },
    // Changes that no longer apply to the server's workbook were made on another version.
    ...(restored.ok ? {} : { initialStatus: { kind: 'conflict', revision: workbook.revision } }),
  });
  return { kind: 'opened', store, sync };
};
