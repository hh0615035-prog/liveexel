// The browser's IndexedDB as workbook storage (built into every browser: no package). One
// database with one object store, holding the open workbook under one key.
import type { Workbook } from '@livetables/contracts';
import type { WorkbookStorage } from './persistence.js';

const DATABASE = 'livetables';
const VERSION = 1;
const STORE = 'workbooks';
const CURRENT = 'current';

const failure = (error: DOMException | null, what: string): Error =>
  error ?? new Error(`IndexedDB ${what} failed`);

/** Workbook storage in IndexedDB. Opens the database on first use. */
export const indexedDbStorage = (factory: IDBFactory): WorkbookStorage => {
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
    load: () => run<unknown>('readonly', (store) => store.get(CURRENT)),
    save: async (workbook: Workbook) => {
      await run('readwrite', (store) => store.put(workbook, CURRENT));
    },
  };
};
