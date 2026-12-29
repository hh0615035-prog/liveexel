import { ApiError, CellId, WorkbookOperationsResult, type CellValue } from '@livetables/contracts';
import type { ApiFailure } from '../api/failure.js';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '../api/client.js';
import { createEvaluationSession } from '../evaluation/session.js';
import { REQUEST_ID, apiError, failed } from '../session/testing.js';
import { memoryQueueStorage, readQueue } from './offline-queue.js';
import { sampleWorkbook } from './sample-workbook.js';
import {
  SAMPLE_ID,
  answered,
  counterKeys,
  fakeWorkbooksApi,
  manualTimers,
  never,
  settle,
} from './server-testing.js';
import { createWorkbookStore } from './store.js';
import { classifyFailure, createWorkbookSync, serverValueOperations } from './sync.js';
import { counterIdentity, renamePrices, setQuantity } from './test-kit.js';

const DELAY = 1_000;
const RETRY = 5_000;
const money = (amount: string): CellValue => ({ type: 'currency', amount, currency: 'USD' });
const num = (value: string): CellValue => ({ type: 'number', value });

const result = (
  revision: number,
  values: readonly { cellId: string; value: CellValue }[] = [],
): WorkbookOperationsResult =>
  WorkbookOperationsResult.parse({ revision, values, errors: [], pending: [] });

/** A failed answer, as classifyFailure takes it. */
const refused = (error: ApiFailure, status: number) => ({ ok: false as const, status, error });

const conflict = (revision: number) =>
  ApiError.parse({
    code: 'CONFLICT',
    message: 'errors.workbook.revisionConflict',
    requestId: REQUEST_ID,
    details: { revision },
  });

const valueOf = (store: ReturnType<typeof createWorkbookStore>, cellId: string) =>
  store
    .getState()
    .workbook.tables.flatMap((table) => table.cells)
    .find((cell) => cell.id === cellId)?.value;

const setup = (options: { revision?: number } = {}) => {
  const store = createWorkbookStore(sampleWorkbook, counterIdentity());
  const server = fakeWorkbooksApi();
  const queue = memoryQueueStorage();
  const clock = manualTimers();
  const sync = createWorkbookSync({
    store,
    api: server.api,
    queue: queue.storage,
    workbookId: SAMPLE_ID,
    revision: options.revision ?? 0,
    identity: counterIdentity(),
    newKey: counterKeys(),
    timers: clock.timers,
    delayMillis: DELAY,
    retryMillis: RETRY,
  });
  return { store, server, queue, clock, sync };
};

describe('workbook sync', () => {
  it('starts saved, with nothing pending and no timer', () => {
    const { sync, clock } = setup({ revision: 3 });
    expect(sync.getState()).toEqual({ status: { kind: 'saved' }, revision: 3, pending: 0 });
    expect(clock.pending()).toBe(0);
  });

  it('sends a change a moment after the last edit, with the base revision and a key', async () => {
    const { store, server, sync, clock, queue } = setup({ revision: 4 });
    server.answer('sendOperations', () => answered(result(5)));
    store.dispatch(setQuantity('2', '4'));
    expect(sync.getState()).toMatchObject({ status: { kind: 'saving' }, pending: 1 });
    await sync.stored();
    expect(readQueue(queue.peek(SAMPLE_ID), SAMPLE_ID)?.waiting).toHaveLength(1);

    await clock.advance(DELAY - 1);
    expect(server.sent()).toHaveLength(0);
    await clock.advance(1);
    expect(server.sent()).toEqual([
      {
        method: 'sendOperations',
        id: SAMPLE_ID,
        request: { baseRevision: 4, operations: [setQuantity('2', '4')] },
        key: 'idempotency-key-0001',
      },
    ]);
    expect(sync.getState()).toEqual({ status: { kind: 'saved' }, revision: 5, pending: 0 });
    await sync.stored();
    expect(queue.peek(SAMPLE_ID)).toBeUndefined();
  });

  it('batches edits made close together, and restarts the wait with each edit', async () => {
    const { store, server, clock } = setup();
    server.answer('sendOperations', () => answered(result(1)));
    store.dispatch(setQuantity('2', '4'));
    await clock.advance(DELAY / 2);
    store.dispatch(renamePrices('Prices', 'Price list'));
    await clock.advance(DELAY / 2);
    expect(server.sent()).toHaveLength(0);
    await clock.advance(DELAY / 2);
    expect(server.sent().map((call) => call.request.operations.length)).toEqual([2]);
  });

  it('sends undo and redo too', async () => {
    const { store, server, clock } = setup();
    server.answer('sendOperations', () => answered(result(1)));
    store.dispatch(setQuantity('2', '4'));
    store.undo();
    await clock.advance(DELAY);
    expect(server.sent()[0]?.request.operations.map((operation) => operation.kind)).toEqual([
      'setCellValue',
      'setCellValue',
    ]);
  });

  it("replaces the local values with the server's, not as an undoable change", async () => {
    const { store, server, clock } = setup();
    server.answer('sendOperations', () =>
      answered(
        result(1, [
          { cellId: 'order-total-1', value: money('14') },
          { cellId: 'order-total-4', value: money('29.35') },
          { cellId: 'no-such-cell', value: money('1') },
        ]),
      ),
    );
    store.dispatch(setQuantity('2', '4'));
    await clock.advance(DELAY);
    expect(valueOf(store, 'order-total-1')).toEqual(money('14'));
    expect(valueOf(store, 'order-total-4')).toEqual(money('29.35'));
    expect(store.getState().undo).toHaveLength(1);
    // Storing the server's values is not a change to send back.
    await clock.advance(DELAY);
    expect(server.sent()).toHaveLength(1);
  });

  it('clears the "local" flag once the server value is stored', async () => {
    const { store, server, clock } = setup();
    const session = createEvaluationSession({ now: () => '2026-12-23T10:00:00Z', millis: () => 0 });
    session.update(store.getState().workbook);
    server.answer('sendOperations', () =>
      answered(
        result(1, [
          { cellId: 'order-total-1', value: money('14') },
          { cellId: 'order-total-4', value: money('29.35') },
        ]),
      ),
    );
    store.dispatch(setQuantity('2', '4'));
    const before = session.update(store.getState().workbook);
    expect(before?.type === 'snapshot' && before.snapshot.cells['order-total-1']?.local).toBe(true);
    await clock.advance(DELAY);
    const after = session.update(store.getState().workbook);
    if (after?.type !== 'snapshot') throw new Error('expected a snapshot');
    expect(after.snapshot.cells['order-total-1']).toMatchObject({
      value: money('14'),
      local: false,
    });
    expect(after.snapshot.cells['order-total-4']).toMatchObject({ local: false });
  });

  it('keeps cells changed again meanwhile, and sends those changes on the new revision', async () => {
    const { store, server, clock, sync } = setup();
    let answer: (value: ApiResult<WorkbookOperationsResult>) => void = () => undefined;
    server.answer(
      'sendOperations',
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    store.dispatch(setQuantity('2', '4'));
    await clock.advance(DELAY);
    store.dispatch(setQuantity('4', '5'));
    expect(sync.getState().pending).toBe(2);
    answer({
      ok: true,
      data: result(1, [{ cellId: 'order-quantity-1', value: num('4') }]),
      requestId: REQUEST_ID,
    });
    await settle();
    expect(valueOf(store, 'order-quantity-1')).toEqual(num('5'));
    server.answer('sendOperations', () => answered(result(2)));
    await clock.advance(0);
    expect(server.sent().map((call) => [call.request.baseRevision, call.key])).toEqual([
      [0, 'idempotency-key-0001'],
      [1, 'idempotency-key-0002'],
    ]);
    expect(sync.getState()).toEqual({ status: { kind: 'saved' }, revision: 2, pending: 0 });
  });

  it('keeps changes made offline and resends the same batch with the same key', async () => {
    const { store, server, clock, sync, queue } = setup();
    server.answer('sendOperations', () => Promise.resolve(failed({ kind: 'network' }, 0)));
    store.dispatch(setQuantity('2', '4'));
    await clock.advance(DELAY);
    expect(sync.getState().status).toEqual({ kind: 'offline' });
    await sync.stored();
    const stored = readQueue(queue.peek(SAMPLE_ID), SAMPLE_ID);
    expect(stored?.sending?.key).toBe('idempotency-key-0001');

    // An edit while offline keeps the status and the retry time.
    store.dispatch(renamePrices('Prices', 'Price list'));
    expect(sync.getState()).toMatchObject({ status: { kind: 'offline' }, pending: 2 });
    expect(clock.nextIn()).toBe(RETRY);

    server.answer('sendOperations', (_id, request) => answered(result(request.baseRevision + 1)));
    await clock.advance(RETRY);
    await clock.advance(0);
    expect(server.sent().map((call) => [call.key, call.request.operations.length])).toEqual([
      ['idempotency-key-0001', 1],
      ['idempotency-key-0001', 1],
      ['idempotency-key-0002', 1],
    ]);
    expect(sync.getState()).toEqual({ status: { kind: 'saved' }, revision: 2, pending: 0 });
  });

  it('sends at once on retry, without waiting for the timer', async () => {
    const { store, server, clock, sync } = setup();
    server.answer('sendOperations', () => Promise.resolve(failed({ kind: 'network' }, 0)));
    store.dispatch(setQuantity('2', '4'));
    await clock.advance(DELAY);
    server.answer('sendOperations', () => answered(result(1)));
    await sync.retry();
    expect(sync.getState().status).toEqual({ kind: 'saved' });
    expect(clock.pending()).toBe(0);
  });

  it('retries after a temporary server error', async () => {
    const { store, server, clock, sync } = setup();
    server.answer('sendOperations', () =>
      Promise.resolve(failed({ kind: 'badResponse', status: 502 }, 502)),
    );
    store.dispatch(setQuantity('2', '4'));
    await clock.advance(DELAY);
    expect(sync.getState().status.kind).toBe('retrying');
    server.answer('sendOperations', () => answered(result(1)));
    await clock.advance(RETRY);
    expect(sync.getState().status).toEqual({ kind: 'saved' });
  });

  it('stops on a conflict and sends nothing more until the user decides', async () => {
    const { store, server, clock, sync } = setup();
    server.answer('sendOperations', () => Promise.resolve(failed(conflict(7), 409)));
    store.dispatch(setQuantity('2', '4'));
    await clock.advance(DELAY);
    expect(sync.getState().status).toEqual({ kind: 'conflict', revision: 7 });
    store.dispatch(renamePrices('Prices', 'Price list'));
    await sync.retry();
    await clock.advance(RETRY * 2);
    expect(server.sent()).toHaveLength(1);
    expect(sync.getState()).toMatchObject({ status: { kind: 'conflict' }, pending: 2 });
  });

  it('stops when the server refuses the changes', async () => {
    const { store, server, clock, sync } = setup();
    const forbidden = apiError('FORBIDDEN', 'errors.auth.forbidden');
    server.answer('sendOperations', () => Promise.resolve(failed(forbidden, 403)));
    store.dispatch(setQuantity('2', '4'));
    await clock.advance(DELAY);
    expect(sync.getState().status).toEqual({ kind: 'rejected', error: forbidden });
    expect(clock.pending()).toBe(0);
  });

  it('pauses when the session ended, and goes on from retry', async () => {
    const { store, server, clock, sync } = setup();
    const ended = apiError('UNAUTHENTICATED', 'errors.auth.required');
    server.answer('sendOperations', () => Promise.resolve(failed(ended, 401)));
    store.dispatch(setQuantity('2', '4'));
    await clock.advance(DELAY);
    expect(sync.getState().status.kind).toBe('paused');
    expect(clock.pending()).toBe(0);
    server.answer('sendOperations', () => answered(result(1)));
    await sync.retry();
    expect(sync.getState().status).toEqual({ kind: 'saved' });
  });

  it('discards the unconfirmed changes and the stored queue', async () => {
    const { store, server, clock, sync, queue } = setup();
    server.answer('sendOperations', () => Promise.resolve(failed(conflict(7), 409)));
    store.dispatch(setQuantity('2', '4'));
    await clock.advance(DELAY);
    await sync.discard();
    expect(queue.peek(SAMPLE_ID)).toBeUndefined();
    store.dispatch(renamePrices('Prices', 'Price list'));
    await clock.advance(DELAY);
    expect(server.sent()).toHaveLength(1);
  });

  it('stops listening once stopped, and keeps the stored queue', async () => {
    const { store, server, clock, sync, queue } = setup();
    server.answer('sendOperations', () => never());
    store.dispatch(setQuantity('2', '4'));
    sync.stop();
    await clock.advance(DELAY);
    store.dispatch(renamePrices('Prices', 'Price list'));
    await sync.stored();
    expect(server.sent()).toHaveLength(0);
    expect(readQueue(queue.peek(SAMPLE_ID), SAMPLE_ID)?.waiting).toHaveLength(1);
  });

  it('sends restored changes at once, the in-flight batch first with its own key', async () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const server = fakeWorkbooksApi({ sendOperations: () => answered(result(3)) });
    const clock = manualTimers();
    const first = setQuantity('2', '4');
    const second = renamePrices('Prices', 'Price list');
    store.applyExternal([first, second]);
    const sync = createWorkbookSync({
      store,
      api: server.api,
      queue: memoryQueueStorage().storage,
      workbookId: SAMPLE_ID,
      revision: 2,
      restored: {
        sending: { key: counterKeys()(), operations: [first] },
        waiting: [second],
      },
      identity: counterIdentity(),
      newKey: () => {
        throw new Error('the restored batch keeps its key');
      },
      timers: clock.timers,
      delayMillis: DELAY,
      retryMillis: RETRY,
    });
    expect(sync.getState()).toMatchObject({ status: { kind: 'saving' }, pending: 2 });
    expect(clock.nextIn()).toBe(0);
    await clock.advance(0);
    expect(server.sent().map((call) => [call.key, call.request.baseRevision])).toEqual([
      ['idempotency-key-0001', 2],
    ]);
    expect(sync.getState().pending).toBe(1);
  });
});

describe('classifyFailure', () => {
  it('tells a revision conflict from a key still in progress and a busy workbook', () => {
    expect(classifyFailure(refused(conflict(9), 409))).toEqual({ kind: 'conflict', revision: 9 });
    for (const message of ['errors.idempotencyKey.inProgress', 'errors.workbook.busy']) {
      const error = apiError('CONFLICT', message);
      expect(classifyFailure(refused(error, 409))).toEqual({ kind: 'retrying', error });
    }
  });

  it('treats rate limits and server errors as temporary, the rest as refused', () => {
    const limited = apiError('RATE_LIMITED', 'errors.rateLimited');
    expect(classifyFailure(refused(limited, 429)).kind).toBe('retrying');
    expect(classifyFailure(refused({ kind: 'badResponse', status: 404 }, 404)).kind).toBe(
      'rejected',
    );
    const invalid = apiError('VALIDATION', 'errors.workbook.invalid');
    expect(classifyFailure(refused(invalid, 400)).kind).toBe('rejected');
  });
});

describe('serverValueOperations', () => {
  it('writes only values that differ, of cells that exist and are not skipped', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const operations = serverValueOperations(
      store,
      result(0, [
        { cellId: 'order-total-1', value: money('7') },
        { cellId: 'order-total-2', value: money('3') },
        { cellId: 'order-total-3', value: money('5') },
        { cellId: 'missing', value: money('1') },
      ]).values,
      new Set([CellId.parse('order-total-3')]),
      counterIdentity(),
    );
    expect(operations).toEqual([
      expect.objectContaining({
        kind: 'setCellValue',
        cell: expect.objectContaining({ cellId: 'order-total-2' }) as unknown,
        to: money('3'),
      }),
    ]);
  });
});
