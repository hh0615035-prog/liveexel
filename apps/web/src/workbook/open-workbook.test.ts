import { Workbook, type WorkbookOperationsResult } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { apiError, failed } from '../session/testing.js';
import { memoryQueueStorage, type QueuedChanges } from './offline-queue.js';
import { openServerWorkbook } from './open-workbook.js';
import { sampleWorkbook } from './sample-workbook.js';
import {
  SAMPLE_ID,
  answered,
  counterKeys,
  fakeWorkbooksApi,
  manualTimers,
} from './server-testing.js';
import { counterIdentity, renamePrices, setQuantity } from './test-kit.js';

const result = (revision: number): WorkbookOperationsResult => ({
  revision,
  values: [],
  errors: [],
  pending: [],
});

const atRevision = (revision: number) => Workbook.parse({ ...sampleWorkbook, revision });

const open = (server: ReturnType<typeof fakeWorkbooksApi>, queue = memoryQueueStorage()) =>
  openServerWorkbook({
    api: server.api,
    queue: queue.storage,
    workbookId: SAMPLE_ID,
    identity: counterIdentity(),
    newKey: counterKeys(),
    timers: manualTimers().timers,
    delayMillis: 1_000,
    retryMillis: 5_000,
  });

const tableName = (workbook: Workbook, id: string) =>
  workbook.tables.find((table) => table.id === id)?.name;

describe('openServerWorkbook', () => {
  it('opens the server workbook at its revision when nothing is queued', async () => {
    const server = fakeWorkbooksApi({ get: () => answered({ workbook: atRevision(6) }) });
    const opened = await open(server);
    if (opened.kind !== 'opened') throw new Error('expected the workbook');
    expect(opened.store.getState().workbook.revision).toBe(6);
    expect(opened.sync.getState()).toEqual({ status: { kind: 'saved' }, revision: 6, pending: 0 });
    expect(server.calls).toEqual([{ method: 'get', id: SAMPLE_ID }]);
  });

  it('reports a workbook it could not load', async () => {
    const missing = apiError('NOT_FOUND', 'errors.workbook.notFound');
    const server = fakeWorkbooksApi({ get: () => Promise.resolve(failed(missing, 404)) });
    expect(await open(server)).toEqual({ kind: 'failed', error: missing });
  });

  it('applies the queued changes on top and sends them on the revision they were made on', async () => {
    const queue = memoryQueueStorage();
    const waiting = [renamePrices('Prices', 'Price list')];
    await queue.storage.save({ workbookId: SAMPLE_ID, revision: 4, sending: null, waiting });
    const server = fakeWorkbooksApi({ get: () => answered({ workbook: atRevision(4) }) });
    const opened = await open(server, queue);
    if (opened.kind !== 'opened') throw new Error('expected the workbook');
    expect(tableName(opened.store.getState().workbook, 'prices')).toBe('Price list');
    // Restored changes are not this session's undoable edits.
    expect(opened.store.getState().undo).toEqual([]);
    expect(opened.sync.getState()).toEqual({
      status: { kind: 'saving' },
      revision: 4,
      pending: 1,
    });
  });

  it('resends the batch that was on its way with its own key before loading', async () => {
    const queue = memoryQueueStorage();
    const key = counterKeys()();
    const queued: QueuedChanges = {
      workbookId: SAMPLE_ID,
      revision: 2,
      sending: { key, operations: [setQuantity('2', '4')] },
      waiting: [renamePrices('Prices', 'Price list')],
    };
    await queue.storage.save(queued);
    const server = fakeWorkbooksApi({
      sendOperations: () => answered(result(3)),
      get: () => answered({ workbook: atRevision(3) }),
    });
    const opened = await open(server, queue);
    if (opened.kind !== 'opened') throw new Error('expected the workbook');
    expect(server.calls.map((call) => call.method)).toEqual(['sendOperations', 'get']);
    expect(server.sent()[0]).toMatchObject({ key, request: { baseRevision: 2 } });
    // The resent change is in the server's workbook now; only the waiting one is pending.
    expect(opened.sync.getState()).toMatchObject({ revision: 3, pending: 1 });
  });

  it('starts in conflict when the queued changes no longer apply to the server workbook', async () => {
    const queue = memoryQueueStorage();
    await queue.storage.save({
      workbookId: SAMPLE_ID,
      revision: 1,
      sending: null,
      waiting: [renamePrices('Old name', 'Price list'), setQuantity('2', '4')],
    });
    const server = fakeWorkbooksApi({ get: () => answered({ workbook: atRevision(5) }) });
    const opened = await open(server, queue);
    if (opened.kind !== 'opened') throw new Error('expected the workbook');
    expect(opened.sync.getState().status).toEqual({ kind: 'conflict', revision: 5 });
    // The changes that still apply are shown, so a copy keeps them.
    expect(tableName(opened.store.getState().workbook, 'prices')).toBe('Prices');
    const order = opened.store.getState().workbook.tables.find((table) => table.id === 'order');
    expect(order?.cells.find((cell) => cell.id === 'order-quantity-1')?.value).toEqual({
      type: 'number',
      value: '4',
    });
  });

  it('ignores a damaged queue and removes an empty one', async () => {
    const damaged = memoryQueueStorage();
    await damaged.storage.save({
      workbookId: SAMPLE_ID,
      revision: -1,
      sending: null,
      waiting: [],
    });
    const server = fakeWorkbooksApi({ get: () => answered({ workbook: atRevision(1) }) });
    const opened = await open(server, damaged);
    expect(opened.kind === 'opened' && opened.sync.getState().pending).toBe(0);

    const empty = memoryQueueStorage();
    await empty.storage.save({ workbookId: SAMPLE_ID, revision: 1, sending: null, waiting: [] });
    await open(server, empty);
    expect(empty.peek(SAMPLE_ID)).toBeUndefined();
  });
});
