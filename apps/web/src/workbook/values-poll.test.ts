import {
  CellId,
  WorkbookValues,
  type CellValue,
  type ServerCellState,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '../api/client.js';
import { failed } from '../session/testing.js';
import { memoryQueueStorage } from './offline-queue.js';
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
import { createWorkbookSync } from './sync.js';
import { counterIdentity, setQuantity } from './test-kit.js';
import { startValuesPoll } from './values-poll.js';

const EVERY = 5_000;
const money = (amount: string): CellValue => ({ type: 'currency', amount, currency: 'USD' });

const values = (
  valuesVersion: number,
  cells: readonly Readonly<Record<string, unknown>>[] = [],
): WorkbookValues =>
  WorkbookValues.parse({
    valuesVersion,
    revision: 0,
    cells: cells.map((cell) => ({ errors: [], unavailableSince: null, ...cell })),
  });

const valueOf = (store: ReturnType<typeof createWorkbookStore>, cellId: string) =>
  store
    .getState()
    .workbook.tables.flatMap((table) => table.cells)
    .find((cell) => cell.id === cellId)?.value;

const setup = () => {
  const store = createWorkbookStore(sampleWorkbook, counterIdentity());
  const server = fakeWorkbooksApi();
  const clock = manualTimers();
  const sync = createWorkbookSync({
    store,
    api: server.api,
    queue: memoryQueueStorage().storage,
    workbookId: SAMPLE_ID,
    revision: 0,
    identity: counterIdentity(),
    newKey: counterKeys(),
    timers: clock.timers,
    delayMillis: 1_000,
    retryMillis: 5_000,
  });
  const answers: Promise<ApiResult<WorkbookValues>>[] = [];
  server.answer('values', () => answers.shift() ?? never());
  const poll = () =>
    startValuesPoll({
      api: server.api,
      workbookId: SAMPLE_ID,
      sync,
      timers: clock.timers,
      intervalMillis: EVERY,
    });
  const asked = () =>
    server.calls.flatMap((call) => (call.method === 'values' ? [call.since] : []));
  return { store, server, clock, sync, answers, poll, asked };
};

describe('polling the server values', () => {
  it('asks for everything first, then for what changed since the version it has', async () => {
    const { store, clock, answers, poll, asked } = setup();
    answers.push(
      answered(values(4, [{ cellId: 'order-total-1', value: money('7') }])),
      answered(values(6, [{ cellId: 'order-total-2', value: money('9.5') }])),
    );
    const started = poll();
    await settle();
    expect(asked()).toEqual([0]);
    await clock.advance(EVERY - 1);
    expect(asked()).toEqual([0]);
    await clock.advance(1);
    expect(asked()).toEqual([0, 4]);
    expect(valueOf(store, 'order-total-2')).toEqual(money('9.5'));
    // Server values are not the user's changes: there is nothing to undo.
    expect(store.undo().ok).toBe(false);
    started.stop();
  });

  it('never writes over a change of this user that the server has not confirmed', async () => {
    const { store, answers, poll } = setup();
    store.dispatch(setQuantity('2', '4'));
    answers.push(
      answered(
        values(2, [
          { cellId: 'order-quantity-1', value: { type: 'number', value: '9' } },
          { cellId: 'order-total-3', value: money('1') },
        ]),
      ),
    );
    const started = poll();
    await settle();
    expect(valueOf(store, 'order-quantity-1')).toEqual({ type: 'number', value: '4' });
    expect(valueOf(store, 'order-total-3')).toEqual(money('1'));
    started.stop();
  });

  it('passes the cells to subscribers, and the cells known so far to late ones', async () => {
    const { answers, poll } = setup();
    const unavailable: ServerCellState = {
      cellId: CellId.parse('order-total-1'),
      value: money('7'),
      errors: ['TIMEOUT'],
      unavailableSince: '2026-12-25T10:00:00.000Z',
    };
    answers.push(answered(values(3, [unavailable])));
    const started = poll();
    const early: (readonly ServerCellState[])[] = [];
    started.subscribe((cells) => early.push(cells));
    await settle();
    const late: (readonly ServerCellState[])[] = [];
    started.subscribe((cells) => late.push(cells));
    expect(early).toEqual([[unavailable]]);
    expect(late).toEqual([[unavailable]]);
    started.stop();
  });

  it('tries again on the next tick after a failure, and stops for good', async () => {
    const { clock, answers, poll, asked } = setup();
    answers.push(Promise.resolve(failed({ kind: 'network' }, 0)), answered(values(1)));
    const started = poll();
    await settle();
    await clock.advance(EVERY);
    expect(asked()).toEqual([0, 0]);
    started.stop();
    expect(clock.pending()).toBe(0);
    await clock.advance(EVERY * 3);
    expect(asked()).toEqual([0, 0]);
  });
});
