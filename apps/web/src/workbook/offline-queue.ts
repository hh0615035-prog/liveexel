// Changes of a workbook that the server has not confirmed yet, kept in memory and in the
// browser's IndexedDB, so edits made offline (or before the page closed) are sent later.
import {
  IdempotencyKey,
  Operation,
  WorkbookId,
  type IdempotencyKey as Key,
  type WorkbookId as Id,
} from '@livetables/contracts';

/** A batch sent to the server and not answered yet. Resent with the same key. */
export interface SentBatch {
  readonly key: Key;
  readonly operations: readonly Operation[];
}

export interface QueuedChanges {
  readonly workbookId: Id;
  /** The server revision the changes were made on. */
  readonly revision: number;
  /** The batch on its way to the server, if any. */
  readonly sending: SentBatch | null;
  /** Changes not sent yet, oldest first. */
  readonly waiting: readonly Operation[];
}

/** Where the queues are kept (IndexedDB in the app), one per workbook. */
export interface QueueStorage {
  /** The stored data, unchecked; undefined when nothing is stored. */
  readonly load: (workbookId: Id) => Promise<unknown>;
  readonly save: (queue: QueuedChanges) => Promise<void>;
  readonly remove: (workbookId: Id) => Promise<void>;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const operationsOf = (value: unknown): Operation[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const operations: Operation[] = [];
  for (const item of value as unknown[]) {
    const parsed = Operation.safeParse(item);
    if (!parsed.success) return undefined;
    operations.push(parsed.data);
  }
  return operations;
};

const batchOf = (value: unknown): SentBatch | null | undefined => {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const key = IdempotencyKey.safeParse(value['key']);
  const operations = operationsOf(value['operations']);
  return key.success && operations !== undefined && operations.length > 0
    ? { key: key.data, operations }
    : undefined;
};

/**
 * Stored data as the queue of `workbookId`, checked against the contracts; undefined when it is
 * not one (another workbook's, damaged, or from an incompatible version).
 */
export const readQueue = (data: unknown, workbookId: Id): QueuedChanges | undefined => {
  if (!isRecord(data)) return undefined;
  const id = WorkbookId.safeParse(data['workbookId']);
  const { revision } = data;
  const sending = batchOf(data['sending']);
  const waiting = operationsOf(data['waiting']);
  if (!id.success || id.data !== workbookId) return undefined;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    return undefined;
  }
  if (sending === undefined || waiting === undefined) return undefined;
  return { workbookId: id.data, revision, sending, waiting };
};

/** Whether the queue holds no change at all. */
export const isEmptyQueue = (queue: QueuedChanges): boolean =>
  queue.sending === null && queue.waiting.length === 0;

/** Queues in memory (tests, and browsers without IndexedDB): kept until the page closes. */
export const memoryQueueStorage = () => {
  const queues = new Map<Id, unknown>();
  let writes = 0;
  const storage: QueueStorage = {
    load: (workbookId) => Promise.resolve(structuredClone(queues.get(workbookId))),
    save: (queue) => {
      queues.set(queue.workbookId, structuredClone(queue));
      writes += 1;
      return Promise.resolve();
    },
    remove: (workbookId) => {
      queues.delete(workbookId);
      writes += 1;
      return Promise.resolve();
    },
  };
  return {
    storage,
    /** The stored data of a workbook (for tests). */
    peek: (workbookId: Id) => queues.get(workbookId),
    get writes() {
      return writes;
    },
  };
};
