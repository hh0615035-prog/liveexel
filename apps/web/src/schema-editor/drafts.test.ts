import { CellSchema, maxWorkbookBytes } from '@livetables/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSchemaDrafts,
  draftKey,
  entryOf,
  keepDrafts,
  loadDrafts,
  memoryDraftStorage,
  readDrafts,
  storedDraftsOf,
  type DraftStorage,
} from './drafts.js';
import { EMPTY_SCHEMA } from './graph.js';

const KEY = 'order:order-r1:order-total';

const schema = (text: string): CellSchema =>
  CellSchema.parse({
    schemaVersion: 1,
    nodes: [
      { id: 'note', kind: 'comment', kindVersion: 1, inputs: [], outputs: [], config: { text } },
    ],
    edges: [],
  });

const A = schema('a');
const B = schema('b');

/** A stored record of the old (current, version 1) format, as IndexedDB keeps it. */
const STORED_V1 = {
  schemaVersion: 1,
  workbookId: 'sample',
  entries: {
    [KEY]: {
      draft: { base: null, schema: A },
      positions: { note: { x: 10, y: 20 } },
    },
    'prices:prices-r1:prices-unit': { positions: { price: { x: 0, y: 0 } } },
  },
};

describe('draft keys', () => {
  it('keys a cell position by its three IDs', () => {
    expect(draftKey({ tableId: 'order', rowId: 'order-r1', columnId: 'order-total' })).toBe(KEY);
  });
});

describe('the draft store', () => {
  it('starts with nothing for a key', () => {
    const drafts = createSchemaDrafts();
    expect(entryOf(drafts.getState(), KEY)).toEqual({ positions: {} });
    expect(drafts.getState().status).toEqual({ kind: 'idle' });
  });

  it('records an edit with the stored schema as its base', () => {
    const drafts = createSchemaDrafts();
    drafts.edit(KEY, null, A);
    expect(entryOf(drafts.getState(), KEY).draft).toEqual({ base: null, schema: A });
  });

  it('keeps the first base through later edits', () => {
    const drafts = createSchemaDrafts();
    drafts.edit(KEY, A, B);
    drafts.edit(KEY, B, schema('c'));
    expect(entryOf(drafts.getState(), KEY).draft?.base).toEqual(A);
  });

  it('drops the draft when an edit returns to the base', () => {
    const drafts = createSchemaDrafts();
    drafts.edit(KEY, A, B);
    drafts.edit(KEY, B, A);
    expect(entryOf(drafts.getState(), KEY).draft).toBeUndefined();
    expect(Object.keys(drafts.getState().entries)).toEqual([]);
  });

  it('treats an empty graph as no schema', () => {
    const drafts = createSchemaDrafts();
    drafts.edit(KEY, null, EMPTY_SCHEMA);
    expect(drafts.getState().entries).toEqual({});
  });

  it('keeps positions apart from the draft', () => {
    const drafts = createSchemaDrafts();
    drafts.setPositions(KEY, { note: { x: 1, y: 2 } });
    expect(entryOf(drafts.getState(), KEY)).toEqual({ positions: { note: { x: 1, y: 2 } } });
    drafts.edit(KEY, null, A);
    drafts.clear(KEY);
    expect(entryOf(drafts.getState(), KEY)).toEqual({ positions: { note: { x: 1, y: 2 } } });
    drafts.setPositions(KEY, {});
    expect(drafts.getState().entries).toEqual({});
  });

  it('keeps the draft when positions change', () => {
    const drafts = createSchemaDrafts();
    drafts.edit(KEY, null, A);
    drafts.setPositions(KEY, { note: { x: 3, y: 4 } });
    expect(entryOf(drafts.getState(), KEY).draft?.schema).toEqual(A);
  });

  it('restores stored entries only for keys this session has not touched', () => {
    const drafts = createSchemaDrafts();
    drafts.edit(KEY, null, B);
    drafts.restore(readDrafts(STORED_V1, 'sample'));
    expect(entryOf(drafts.getState(), KEY).draft?.schema).toEqual(B);
    expect(entryOf(drafts.getState(), 'prices:prices-r1:prices-unit').positions).toEqual({
      price: { x: 0, y: 0 },
    });
  });

  it('notifies subscribers of changes', () => {
    const drafts = createSchemaDrafts();
    const listener = vi.fn();
    const stop = drafts.subscribe(listener);
    drafts.edit(KEY, null, A);
    drafts.setStatus({ kind: 'saved' });
    stop();
    drafts.clear(KEY);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('reading stored drafts', () => {
  it('reads a stored record of the current format', () => {
    expect(readDrafts(STORED_V1, 'sample')).toEqual(STORED_V1.entries);
  });

  it('ignores the drafts of another workbook, and data that is not drafts', () => {
    expect(readDrafts(STORED_V1, 'other')).toEqual({});
    expect(readDrafts(undefined, 'sample')).toEqual({});
    expect(readDrafts({ ...STORED_V1, schemaVersion: 2 }, 'sample')).toEqual({});
    expect(readDrafts({ ...STORED_V1, extra: true }, 'sample')).toEqual({});
    const badSchema = {
      ...STORED_V1,
      entries: { [KEY]: { draft: { base: null, schema: { nodes: 'x' } }, positions: {} } },
    };
    expect(readDrafts(badSchema, 'sample')).toEqual({});
    const badPoint = { ...STORED_V1, entries: { [KEY]: { positions: { a: { x: 'left' } } } } };
    expect(readDrafts(badPoint, 'sample')).toEqual({});
  });

  it('loads through the storage, and reads a failing storage as empty', async () => {
    expect(await loadDrafts(memoryDraftStorage(STORED_V1), 'sample')).toEqual(STORED_V1.entries);
    const failing: DraftStorage = {
      load: () => Promise.reject(new Error('blocked')),
      save: () => Promise.resolve(),
    };
    expect(await loadDrafts(failing, 'sample')).toEqual({});
  });

  it('stores records that read back the same', () => {
    const record = storedDraftsOf('sample', STORED_V1.entries);
    expect(record).toEqual(STORED_V1);
    expect(readDrafts(JSON.parse(JSON.stringify(record)), 'sample')).toEqual(STORED_V1.entries);
  });
});

describe('keeping drafts in the browser', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('saves a moment after the last change, once for a burst', async () => {
    const drafts = createSchemaDrafts();
    const storage = memoryDraftStorage();
    const saver = keepDrafts(drafts, storage, 'sample', 500);
    drafts.edit(KEY, null, A);
    await vi.advanceTimersByTimeAsync(400);
    drafts.edit(KEY, null, B);
    await vi.advanceTimersByTimeAsync(400);
    expect(storage.saves).toBe(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(storage.saves).toBe(1);
    expect(readDrafts(storage.data, 'sample')[KEY]?.draft?.schema).toEqual(B);
    expect(drafts.getState().status).toEqual({ kind: 'saved' });
    saver.stop();
  });

  it('does not save for a status change alone, nor what is saved already', async () => {
    const drafts = createSchemaDrafts();
    const storage = memoryDraftStorage();
    const saver = keepDrafts(drafts, storage, 'sample', 10);
    drafts.setStatus({ kind: 'idle' });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(50);
    expect(storage.saves).toBe(0);
    await saver.flush();
    expect(storage.saves).toBe(0);
    saver.stop();
  });

  it('saves at once when asked to (drafts changed before saving started)', async () => {
    const drafts = createSchemaDrafts();
    drafts.edit(KEY, null, A);
    const storage = memoryDraftStorage();
    const saver = keepDrafts(drafts, storage, 'sample', 10_000, { saveNow: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.saves).toBe(1);
    saver.stop();
  });

  it('flushes a pending change now', async () => {
    const drafts = createSchemaDrafts();
    const storage = memoryDraftStorage();
    const saver = keepDrafts(drafts, storage, 'sample', 10_000);
    drafts.edit(KEY, null, A);
    await saver.flush();
    expect(storage.saves).toBe(1);
    saver.stop();
  });

  it('reports a failed save', async () => {
    const drafts = createSchemaDrafts();
    const storage: DraftStorage = {
      load: () => Promise.resolve(undefined),
      save: () => Promise.reject(new Error('quota')),
    };
    const saver = keepDrafts(drafts, storage, 'sample', 10);
    drafts.edit(KEY, null, A);
    await vi.advanceTimersByTimeAsync(20);
    expect(drafts.getState().status).toEqual({ kind: 'failed' });
    saver.stop();
  });

  it('does not save drafts over the workbook size limit', async () => {
    const drafts = createSchemaDrafts();
    const storage = memoryDraftStorage();
    const saver = keepDrafts(drafts, storage, 'sample', 10);
    drafts.edit(KEY, null, schema('x'.repeat(maxWorkbookBytes)));
    await vi.advanceTimersByTimeAsync(20);
    expect(storage.saves).toBe(0);
    expect(drafts.getState().status).toEqual({ kind: 'tooLarge' });
    saver.stop();
  });

  it('stops saving once stopped', async () => {
    const drafts = createSchemaDrafts();
    const storage = memoryDraftStorage();
    const saver = keepDrafts(drafts, storage, 'sample', 10);
    drafts.edit(KEY, null, A);
    saver.stop();
    await vi.advanceTimersByTimeAsync(50);
    drafts.edit(KEY, null, B);
    await vi.advanceTimersByTimeAsync(50);
    expect(storage.saves).toBe(0);
  });

  it('saves the newest drafts last when a save is running', async () => {
    const drafts = createSchemaDrafts();
    let release: () => void = () => undefined;
    const saved: unknown[] = [];
    const storage: DraftStorage = {
      load: () => Promise.resolve(undefined),
      save: (data) => {
        saved.push(data);
        return saved.length === 1
          ? new Promise<void>((resolve) => {
              release = resolve;
            })
          : Promise.resolve();
      },
    };
    const saver = keepDrafts(drafts, storage, 'sample', 10);
    drafts.edit(KEY, null, A);
    await vi.advanceTimersByTimeAsync(20);
    drafts.edit(KEY, null, B);
    const second = saver.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toHaveLength(1);
    release();
    await second;
    expect(saved).toHaveLength(2);
    expect(readDrafts(saved[1], 'sample')[KEY]?.draft?.schema).toEqual(B);
    saver.stop();
  });
});
