// The browser's IndexedDB (built into every browser: no package). One database with one object
// store, holding the schema editor's unsaved drafts under one key and, per workbook, the changes
// the server has not confirmed yet (the offline queue). Workbooks themselves live on the server.
import type { StoredSchemaDrafts, WorkbookId } from '@livetables/contracts';
import type { DraftStorage } from '../schema-editor/drafts.js';
import type { QueueStorage, QueuedChanges } from './offline-queue.js';

const DATABASE = 'livetables';
const VERSION = 1;
const STORE = 'workbooks';
const DRAFTS = 'schema-drafts';
/** Key prefix of a workbook's offline queue. */
const QUEUE = 'queue:';

const failure = (error: DOMException | null, what: string): Error =>
  error ?? new Error(`IndexedDB ${what} failed`);

/** Reads, writes and deletes keys of the object store. Opens the database on first use. */
const objectStore = (factory: IDBFactory) => {
  let database: Promise<IDBDatabase> | undefined;

  const open = (): Promise<IDBDatabase> => {
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DATABASE, VERSION);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(failure(request.error, 'open'));
      };
      request.onblocked = () => {
        reject(new Error('IndexedDB open blocked'));
      };
    });
    // A failed open is retried next time instead of failing forever.
    void database.catch(() => {
      database = undefined;
    });
    return database;
  };

  const run = async <T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => {
        resolve(request.result);
      };
      transaction.onerror = () => {
        reject(failure(transaction.error, mode));
      };
      transaction.onabort = () => {
        reject(failure(transaction.error, mode));
      };
    });
  };

  return {
    get: (key: string) => run<unknown>('readonly', (store) => store.get(key)),
    put: async (key: string, value: unknown) => {
      await run('readwrite', (store) => store.put(value, key));
    },
    delete: async (key: string) => {
      await run('readwrite', (store) => store.delete(key));
    },
  };
};

/** The offline queues of the workbooks, in IndexedDB. */
export const indexedDbQueueStorage = (factory: IDBFactory): QueueStorage => {
  const store = objectStore(factory);
  const keyOf = (workbookId: WorkbookId) => `${QUEUE}${workbookId}`;
  return {
    load: (workbookId) => store.get(keyOf(workbookId)),
    save: (queue: QueuedChanges) => store.put(keyOf(queue.workbookId), queue),
    remove: (workbookId) => store.delete(keyOf(workbookId)),
  };
};

/** Storage of the schema editor's drafts in IndexedDB (same database, another key). */
export const indexedDbDraftStorage = (factory: IDBFactory): DraftStorage => {
  const store = objectStore(factory);
  return {
    load: () => store.get(DRAFTS),
    save: (data: StoredSchemaDrafts) => store.put(DRAFTS, data),
  };
};
