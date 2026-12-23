import { WORKBOOK_SCHEMA_VERSION, Workbook, maxWorkbookBytes } from '@livetables/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyWorkbook } from './empty-workbook.js';
import {
  autoSave,
  loadWorkbook,
  memoryStorage,
  readWorkbook,
  workbookBytes,
  type SaveStatus,
  type WorkbookStorage,
} from './persistence.js';
import { sampleWorkbook } from './sample-workbook.js';
import { createWorkbookStore } from './store.js';
import { counterIdentity, renamePrices } from './test-kit.js';

describe('readWorkbook', () => {
  it('reads a stored workbook of the current format', () => {
    expect(readWorkbook(structuredClone(sampleWorkbook))).toEqual(sampleWorkbook);
  });

  it('reads a workbook saved before row names, row heights and the new styles existed', () => {
    // As P18 stored it: no row names or heights, no border, radius or font.
    const old = {
      id: 'w',
      workspaceId: 'local',
      name: 'Old',
      schemaVersion: 1,
      revision: 3,
      tables: [
        {
          id: 't',
          name: 'T',
          position: { x: 0, y: 0 },
          size: { width: 100, height: 100 },
          columns: [{ id: 'c', name: 'C', type: 'text', width: 100 }],
          rows: [{ id: 'r' }],
          cells: [
            {
              id: 'x',
              rowId: 'r',
              columnId: 'c',
              value: { type: 'text', value: 'kept' },
              style: { bold: true },
            },
          ],
        },
      ],
    };
    expect(readWorkbook(old)?.tables[0]?.cells[0]?.value).toEqual({ type: 'text', value: 'kept' });
  });

  it.each([
    ['nothing usable', 'text'],
    ['null', null],
    ['no version', { ...sampleWorkbook, schemaVersion: undefined }],
    ['a version that is not a whole number', { ...sampleWorkbook, schemaVersion: 1.5 }],
    ['a newer version', { ...sampleWorkbook, schemaVersion: WORKBOOK_SCHEMA_VERSION + 1 }],
    ['an older version with no migration', { ...sampleWorkbook, schemaVersion: 0 }],
    ['a broken workbook', { ...sampleWorkbook, tables: 'none' }],
    ['unknown fields', { ...sampleWorkbook, extra: true }],
  ])('refuses %s', (_case, data) => {
    expect(readWorkbook(data)).toBeUndefined();
  });
});

describe('loadWorkbook', () => {
  it('tells loaded, empty, unreadable and unavailable apart', async () => {
    expect(await loadWorkbook(memoryStorage(sampleWorkbook))).toEqual({
      kind: 'loaded',
      workbook: sampleWorkbook,
    });
    expect(await loadWorkbook(memoryStorage())).toEqual({ kind: 'empty' });
    expect(await loadWorkbook(memoryStorage({ schemaVersion: 1 }))).toEqual({
      kind: 'unreadable',
    });
    const broken: WorkbookStorage = {
      load: () => Promise.reject(new Error('blocked')),
      save: () => Promise.resolve(),
    };
    expect(await loadWorkbook(broken)).toEqual({ kind: 'unavailable' });
  });
});

describe('emptyWorkbook', () => {
  it('is a valid workbook with no tables, in the local workspace unless given one', () => {
    expect(emptyWorkbook('New', () => 'w1')).toEqual({
      id: 'w1',
      workspaceId: 'local',
      name: 'New',
      schemaVersion: WORKBOOK_SCHEMA_VERSION,
      revision: 0,
      tables: [],
    });
    expect(emptyWorkbook('New', () => 'w2', 'team').workspaceId).toBe('team');
    expect(() => emptyWorkbook('', () => 'w3')).toThrow();
  });
});

describe('autoSave', () => {
  const DELAY = 500;
  let statuses: SaveStatus[];

  beforeEach(() => {
    vi.useFakeTimers();
    statuses = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (storage = memoryStorage(), saveNow = false) => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const saver = autoSave(store, storage, {
      delayMillis: DELAY,
      onStatus: (status) => statuses.push(status),
      saveNow,
    });
    return { store, storage, saver };
  };
  const stored = async (storage: WorkbookStorage) => (await storage.load()) as Workbook | undefined;

  it('saves once, a moment after the last of several changes', async () => {
    const { store, storage } = setup();
    store.dispatch(renamePrices('Prices', 'A'));
    await vi.advanceTimersByTimeAsync(DELAY - 1);
    store.dispatch(renamePrices('A', 'B'));
    await vi.advanceTimersByTimeAsync(DELAY - 1);
    expect(storage.saves).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(storage.saves).toBe(1);
    expect((await stored(storage))?.tables[0]?.name).toBe('B');
    expect(statuses.map((status) => status.kind)).toEqual(['saving', 'saving', 'saved']);
  });

  it('saves nothing until something changes, unless asked to save at once', async () => {
    const quiet = setup();
    await vi.advanceTimersByTimeAsync(DELAY * 4);
    expect(quiet.storage.saves).toBe(0);
    expect(statuses).toEqual([]);
    const eager = setup(memoryStorage(), true);
    await vi.advanceTimersByTimeAsync(0);
    expect(eager.storage.saves).toBe(1);
    expect(await stored(eager.storage)).toEqual(sampleWorkbook);
  });

  it('ignores a refused change: nothing to save, and the status does not say "saving"', async () => {
    const { store, storage } = setup();
    // The table is not called "Wrong", so this change is refused and the workbook stays as is.
    expect(store.dispatch(renamePrices('Wrong', 'A')).ok).toBe(false);
    await vi.advanceTimersByTimeAsync(DELAY * 2);
    expect(storage.saves).toBe(0);
    expect(statuses).toEqual([]);
  });

  it('saves an undo too, and nothing when a change is undone before saving', async () => {
    const { store, storage } = setup();
    store.dispatch(renamePrices('Prices', 'A'));
    store.undo();
    await vi.advanceTimersByTimeAsync(DELAY);
    // Undo makes a new (equal) workbook, so it is saved once.
    expect(storage.saves).toBe(1);
    expect((await stored(storage))?.tables[0]?.name).toBe('Prices');
  });

  it('saves at once on flush, and drops pending changes on stop', async () => {
    const { store, storage, saver } = setup();
    store.dispatch(renamePrices('Prices', 'A'));
    await saver.flush();
    expect(storage.saves).toBe(1);
    await saver.flush();
    expect(storage.saves).toBe(1);
    store.dispatch(renamePrices('A', 'B'));
    saver.stop();
    await vi.advanceTimersByTimeAsync(DELAY * 2);
    expect(storage.saves).toBe(1);
    store.dispatch(renamePrices('B', 'C'));
    await vi.advanceTimersByTimeAsync(DELAY * 2);
    expect(storage.saves).toBe(1);
  });

  it('never overlaps saves, and saves the newest workbook last', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    let first = true;
    const slow: WorkbookStorage = {
      load: () => Promise.resolve(undefined),
      save: async (workbook) => {
        order.push(`start ${workbook.tables[0]?.name ?? ''}`);
        if (first) {
          first = false;
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        order.push(`end ${workbook.tables[0]?.name ?? ''}`);
      },
    };
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const watched = autoSave(store, slow, { delayMillis: DELAY, onStatus: () => undefined });
    store.dispatch(renamePrices('Prices', 'A'));
    await vi.advanceTimersByTimeAsync(DELAY);
    store.dispatch(renamePrices('A', 'B'));
    const flushed = watched.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['start A']);
    release();
    await flushed;
    expect(order).toEqual(['start A', 'end A', 'start B', 'end B']);
  });

  it('reports a failed save, and saves again after the next change', async () => {
    let fail = true;
    const flaky: WorkbookStorage = {
      load: () => Promise.resolve(undefined),
      save: () => (fail ? Promise.reject(new Error('quota')) : Promise.resolve()),
    };
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    autoSave(store, flaky, { delayMillis: DELAY, onStatus: (status) => statuses.push(status) });
    store.dispatch(renamePrices('Prices', 'A'));
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(statuses.at(-1)).toEqual({ kind: 'failed' });
    fail = false;
    store.dispatch(renamePrices('A', 'B'));
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(statuses.at(-1)).toEqual({ kind: 'saved' });
  });

  it('does not save a workbook over the size limit', async () => {
    const storage = memoryStorage();
    const prices = sampleWorkbook.tables[0]!;
    // One text value of a little over the limit (sizes are counted as stored, in bytes of JSON).
    const huge = Workbook.parse({
      ...sampleWorkbook,
      tables: [
        {
          ...prices,
          cells: [
            {
              id: 'huge',
              rowId: 'prices-r1',
              columnId: 'prices-item',
              value: { type: 'text', value: 'x'.repeat(maxWorkbookBytes) },
            },
          ],
        },
      ],
    });
    expect(workbookBytes(sampleWorkbook)).toBeLessThan(maxWorkbookBytes);
    expect(workbookBytes(huge)).toBeGreaterThan(maxWorkbookBytes);
    const store = createWorkbookStore(huge, counterIdentity());
    autoSave(store, storage, {
      delayMillis: DELAY,
      onStatus: (status) => statuses.push(status),
      saveNow: true,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.saves).toBe(0);
    expect(statuses.at(-1)).toEqual({ kind: 'tooLarge', maxBytes: maxWorkbookBytes });
  });
});
