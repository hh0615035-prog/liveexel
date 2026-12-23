// Keeps the workbook in the browser while there is no server: reads it back at start (through
// the contracts' migrations and schema, like any stored data) and saves it a moment after each
// change. The storage itself (IndexedDB in the app) is passed in, so this logic is testable.
import {
  Workbook,
  applyMigrations,
  maxWorkbookBytes,
  type VersionedData,
} from '@livetables/contracts';
import type { WorkbookHistory } from './history.js';

/** Where the workbook is kept: one workbook, the one last open. */
export interface WorkbookStorage {
  /** The stored data, unchecked; undefined when nothing is stored. */
  readonly load: () => Promise<unknown>;
  readonly save: (workbook: Workbook) => Promise<void>;
}

export type LoadResult =
  | { readonly kind: 'loaded'; readonly workbook: Workbook }
  /** Nothing stored yet. */
  | { readonly kind: 'empty' }
  /** Stored data that is not a workbook this version can open. */
  | { readonly kind: 'unreadable' }
  /** The storage could not be read at all. */
  | { readonly kind: 'unavailable' };

const isVersioned = (data: unknown): data is VersionedData =>
  typeof data === 'object' &&
  data !== null &&
  'schemaVersion' in data &&
  Number.isInteger(data.schemaVersion);

/** Stored data as a workbook of the current format, or undefined when it is not one. */
export const readWorkbook = (data: unknown): Workbook | undefined => {
  if (!isVersioned(data)) return undefined;
  let migrated: VersionedData;
  try {
    migrated = applyMigrations(data);
  } catch {
    // Newer than this version, or a version with no migration.
    return undefined;
  }
  const parsed = Workbook.safeParse(migrated);
  return parsed.success ? parsed.data : undefined;
};

export const loadWorkbook = async (storage: WorkbookStorage): Promise<LoadResult> => {
  let data: unknown;
  try {
    data = await storage.load();
  } catch {
    return { kind: 'unavailable' };
  }
  if (data === undefined) return { kind: 'empty' };
  const workbook = readWorkbook(data);
  return workbook === undefined ? { kind: 'unreadable' } : { kind: 'loaded', workbook };
};

/** The size of a workbook as stored, in bytes of JSON (what the workbook limit counts). */
export const workbookBytes = (workbook: Workbook): number =>
  new TextEncoder().encode(JSON.stringify(workbook)).length;

export type SaveStatus =
  /** Nothing to report: unchanged since it was opened. */
  | { readonly kind: 'idle' }
  /** Changed; saving soon or now. */
  | { readonly kind: 'saving' }
  | { readonly kind: 'saved' }
  | { readonly kind: 'failed' }
  /** Over the workbook size limit, so not saved. */
  | { readonly kind: 'tooLarge'; readonly maxBytes: number }
  /** At start: the stored workbook could not be opened, so another one was opened. */
  | { readonly kind: 'unreadable' }
  /** At start: the browser storage could not be read. */
  | { readonly kind: 'unavailable' };

/** What autoSave watches: the workbook store (its state and change notifications). */
export interface SaveSource {
  readonly getState: () => WorkbookHistory;
  readonly subscribe: (listener: (state: WorkbookHistory) => void) => () => void;
}

export interface AutoSaveOptions {
  /** Quiet time after the last change before saving, in milliseconds. */
  readonly delayMillis: number;
  readonly onStatus: (status: SaveStatus) => void;
  /** Save the current workbook at once (it is not stored yet), not only after changes. */
  readonly saveNow?: boolean;
}

export interface AutoSaver {
  /** Saves a pending change now (before the page closes). */
  readonly flush: () => Promise<void>;
  /** Stops watching; a pending change is dropped. */
  readonly stop: () => void;
}

/**
 * Saves the store's workbook `delayMillis` after the last change: a burst of changes is saved
 * once, saves never overlap, and the newest workbook is always the one saved last.
 */
export const autoSave = (
  source: SaveSource,
  storage: WorkbookStorage,
  { delayMillis, onStatus, saveNow = false }: AutoSaveOptions,
): AutoSaver => {
  let saved: Workbook | undefined = saveNow ? undefined : source.getState().workbook;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;

  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const write = async (): Promise<void> => {
    clearTimer();
    // One save at a time: wait for the one running, then save whatever is newest.
    while (running !== undefined) await running;
    const workbook = source.getState().workbook;
    if (stopped || workbook === saved) return;
    if (workbookBytes(workbook) > maxWorkbookBytes) {
      onStatus({ kind: 'tooLarge', maxBytes: maxWorkbookBytes });
      return;
    }
    running = (async () => {
      try {
        await storage.save(workbook);
        saved = workbook;
        if (!stopped && source.getState().workbook === workbook) onStatus({ kind: 'saved' });
      } catch {
        if (!stopped) onStatus({ kind: 'failed' });
      } finally {
        running = undefined;
      }
    })();
    await running;
  };

  const schedule = (delay: number) => {
    clearTimer();
    onStatus({ kind: 'saving' });
    timer = setTimeout(() => {
      void write();
    }, delay);
  };

  const unsubscribe = source.subscribe((state) => {
    if (state.workbook !== saved) schedule(delayMillis);
  });
  if (saveNow) schedule(0);

  return {
    flush: write,
    stop: () => {
      stopped = true;
      clearTimer();
      unsubscribe();
    },
  };
};

/** Storage in memory (tests, and browsers without IndexedDB): kept until the page closes. */
export const memoryStorage = (initial?: unknown): WorkbookStorage & { readonly saves: number } => {
  let data = initial;
  let saves = 0;
  return {
    load: () => Promise.resolve(data),
    save: (workbook) => {
      data = workbook;
      saves += 1;
      return Promise.resolve();
    },
    get saves() {
      return saves;
    },
  };
};
