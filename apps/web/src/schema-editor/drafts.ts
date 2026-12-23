// Unsaved schema changes, kept per editor tab (per cell position) apart from the workbook: closing
// a tab or the page never loses them, and only "Apply" turns one into a setCellSchema operation.
// Each entry also keeps where the user placed the nodes (layout only: moving a node is not a
// schema change). They are kept in the browser next to the workbook and read back through zod.
import {
  SCHEMA_DRAFTS_VERSION,
  StoredSchemaDrafts,
  maxWorkbookBytes,
  type CellSchema,
} from '@livetables/contracts';
import { createStore } from 'zustand/vanilla';
import type { CellPosition } from '../canvas/flow.js';
import { sameSchema, type Point } from './graph.js';

/** The key of a cell position's tab and draft. IDs never contain ":". */
export const draftKey = (position: CellPosition): string =>
  `${position.tableId}:${position.rowId}:${position.columnId}`;

export interface Draft {
  readonly base: CellSchema | null;
  readonly schema: CellSchema;
}

export interface DraftEntry {
  readonly draft?: Draft | undefined;
  readonly positions: Readonly<Record<string, Point>>;
}

export type DraftSaveStatus =
  | { readonly kind: 'idle' }
  | { readonly kind: 'saved' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'tooLarge' };

export interface DraftsState {
  readonly entries: Readonly<Record<string, DraftEntry>>;
  readonly status: DraftSaveStatus;
}

export interface SchemaDrafts {
  readonly getState: () => DraftsState;
  readonly subscribe: (listener: (state: DraftsState, previous: DraftsState) => void) => () => void;
  /**
   * Records an edit. `stored` is the cell's schema now, which becomes the draft's base when no
   * draft exists yet; a schema equal to the base leaves no draft.
   */
  readonly edit: (key: string, stored: CellSchema | null, schema: CellSchema) => void;
  /** Drops the draft (after it is applied, or to discard it). Positions stay. */
  readonly clear: (key: string) => void;
  readonly setPositions: (key: string, positions: Readonly<Record<string, Point>>) => void;
  /** Adds stored entries for keys this session has not touched yet. */
  readonly restore: (entries: Readonly<Record<string, DraftEntry>>) => void;
  readonly setStatus: (status: DraftSaveStatus) => void;
}

const NO_POSITIONS: Readonly<Record<string, Point>> = {};
const EMPTY_ENTRY: DraftEntry = { positions: NO_POSITIONS };

/** The entry of a key (no draft and no positions when there is none). */
export const entryOf = (state: DraftsState, key: string): DraftEntry =>
  (Object.hasOwn(state.entries, key) ? state.entries[key] : undefined) ?? EMPTY_ENTRY;

/** An entry worth keeping: one with a draft or with positions. */
const keep = (entries: Record<string, DraftEntry>, key: string, entry: DraftEntry) => {
  if (entry.draft === undefined && Object.keys(entry.positions).length === 0) delete entries[key];
  else entries[key] = entry;
};

export const createSchemaDrafts = (
  initial: Readonly<Record<string, DraftEntry>> = {},
): SchemaDrafts => {
  const store = createStore<DraftsState>()(() => ({ entries: initial, status: { kind: 'idle' } }));
  const update = (key: string, change: (entry: DraftEntry) => DraftEntry) => {
    store.setState((state) => {
      const entries = { ...state.entries };
      keep(entries, key, change(entryOf(state, key)));
      return { entries };
    });
  };
  return {
    getState: store.getState,
    subscribe: store.subscribe,
    edit: (key, stored, schema) => {
      update(key, (entry) => {
        const base = entry.draft?.base ?? stored;
        const { positions } = entry;
        return sameSchema(base, schema) ? { positions } : { positions, draft: { base, schema } };
      });
    },
    clear: (key) => {
      update(key, ({ positions }) => ({ positions }));
    },
    setPositions: (key, positions) => {
      update(key, (entry) => ({ ...entry, positions }));
    },
    restore: (entries) => {
      store.setState((state) => ({ entries: { ...entries, ...state.entries } }));
    },
    setStatus: (status) => {
      store.setState({ status });
    },
  };
};

// ---- keeping drafts in the browser --------------------------------------------------------------

/** Where drafts are kept (IndexedDB in the app): one record, for the open workbook. */
export interface DraftStorage {
  /** The stored data, unchecked; undefined when nothing is stored. */
  readonly load: () => Promise<unknown>;
  readonly save: (data: StoredSchemaDrafts) => Promise<void>;
}

/** The stored drafts of a workbook, read through zod; none when they are another's or invalid. */
export const readDrafts = (
  data: unknown,
  workbookId: string,
): Readonly<Record<string, DraftEntry>> => {
  const parsed = StoredSchemaDrafts.safeParse(data);
  if (!parsed.success || parsed.data.workbookId !== workbookId) return {};
  return parsed.data.entries;
};

export const loadDrafts = async (
  storage: DraftStorage,
  workbookId: string,
): Promise<Readonly<Record<string, DraftEntry>>> => {
  try {
    return readDrafts(await storage.load(), workbookId);
  } catch {
    return {};
  }
};

/** The record to store for a workbook's drafts. */
export const storedDraftsOf = (
  workbookId: string,
  entries: Readonly<Record<string, DraftEntry>>,
): StoredSchemaDrafts => ({ schemaVersion: SCHEMA_DRAFTS_VERSION, workbookId, entries });

export interface DraftSaver {
  readonly flush: () => Promise<void>;
  readonly stop: () => void;
}

/**
 * Saves the drafts `delayMillis` after the last change, one save at a time, the newest last.
 * Drafts over the workbook size limit are not saved (the status says so). `saveNow` saves the
 * current drafts at once too (they changed before saving started).
 */
export const keepDrafts = (
  drafts: SchemaDrafts,
  storage: DraftStorage,
  workbookId: string,
  delayMillis: number,
  { saveNow = false }: { readonly saveNow?: boolean } = {},
): DraftSaver => {
  let saved = saveNow ? undefined : drafts.getState().entries;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;

  const write = async (): Promise<void> => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    while (running !== undefined) await running;
    const { entries } = drafts.getState();
    if (stopped || entries === saved) return;
    const data = storedDraftsOf(workbookId, entries);
    if (new TextEncoder().encode(JSON.stringify(data)).length > maxWorkbookBytes) {
      drafts.setStatus({ kind: 'tooLarge' });
      return;
    }
    running = (async () => {
      try {
        await storage.save(data);
        saved = entries;
        if (!stopped) drafts.setStatus({ kind: 'saved' });
      } catch {
        if (!stopped) drafts.setStatus({ kind: 'failed' });
      } finally {
        running = undefined;
      }
    })();
    await running;
  };

  const schedule = (delay: number) => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      void write();
    }, delay);
  };
  const unsubscribe = drafts.subscribe((state, previous) => {
    if (state.entries !== previous.entries && state.entries !== saved) schedule(delayMillis);
  });
  if (saveNow) schedule(0);

  return {
    flush: write,
    stop: () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe();
    },
  };
};

/** Draft storage in memory (tests, and browsers without IndexedDB). */
export const memoryDraftStorage = (
  initial?: unknown,
): DraftStorage & { readonly saves: number; readonly data: unknown } => {
  let data = initial;
  let saves = 0;
  return {
    load: () => Promise.resolve(data),
    save: (next) => {
      data = next;
      saves += 1;
      return Promise.resolve();
    },
    get saves() {
      return saves;
    },
    get data() {
      return data;
    },
  };
};
