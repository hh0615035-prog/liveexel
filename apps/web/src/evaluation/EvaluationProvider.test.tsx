import { describe, expect, it } from 'vitest';
import tokensCss from '../styles/tokens.css?raw';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity, renamePrices, setQuantity } from '../workbook/test-kit.js';
import {
  RECOMPUTE_FLASH_MS,
  connectEvaluation,
  type EvaluationWorker,
} from './EvaluationProvider.js';
import { isWorkbookMessage, isWorkerReply, type EvaluationSnapshot } from './protocol.js';
import { createEvaluationSession } from './session.js';
import { serveEvaluation, type WorkerScope } from './worker-host.js';

type Listener = (event: { readonly data: unknown }) => void;

const clock = { now: () => '2026-12-23T10:00:00Z', millis: () => 0 };

/** A worker whose thread is the real host and session, answering at once. */
const fakeWorker = () => {
  const toPage: Listener[] = [];
  const toWorker: Listener[] = [];
  const posted: unknown[] = [];
  let terminated = false;
  const scope: WorkerScope = {
    postMessage: (message) => {
      for (const listener of toPage) listener({ data: message });
    },
    addEventListener: (_type, listener) => {
      toWorker.push(listener);
    },
  };
  serveEvaluation(scope, createEvaluationSession(clock));
  const worker: EvaluationWorker = {
    postMessage: (message) => {
      posted.push(message);
      if (!terminated) for (const listener of toWorker) listener({ data: message });
    },
    addEventListener: (_type, listener) => {
      toPage.push(listener);
    },
    terminate: () => {
      terminated = true;
    },
  };
  return {
    worker,
    posted,
    send: (data: unknown) => toWorker.forEach((l) => l({ data })),
    isTerminated: () => terminated,
  };
};

describe('connectEvaluation', () => {
  it('evaluates the open workbook in the worker, again after each change, until stopped', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const { worker, posted, isTerminated } = fakeWorker();
    const snapshots: EvaluationSnapshot[] = [];
    const stop = connectEvaluation(store, worker, (snapshot) => snapshots.push(snapshot));

    expect(snapshots.map((snapshot) => snapshot.generation)).toEqual([1]);
    store.dispatch(setQuantity('2', '4'));
    expect(snapshots.map((snapshot) => snapshot.generation)).toEqual([1, 2]);
    expect(snapshots[1]?.cells['order-total-1']).toMatchObject({ local: true });
    // A rename is posted, but changes no value: the worker sends nothing back.
    store.dispatch(renamePrices('Prices', 'Costs'));
    expect(posted).toHaveLength(3);
    expect(snapshots).toHaveLength(2);

    stop();
    expect(isTerminated()).toBe(true);
    store.dispatch(setQuantity('4', '5'));
    expect(posted).toHaveLength(3);
  });

  it('posts the whole workbook as one message', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const { worker, posted } = fakeWorker();
    connectEvaluation(store, worker, () => undefined);
    expect(posted).toEqual([{ type: 'workbook', workbook: store.getState().workbook }]);
  });
});

describe('the worker host', () => {
  it('ignores messages that are not a workbook', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const { worker, send } = fakeWorker();
    const snapshots: EvaluationSnapshot[] = [];
    connectEvaluation(store, worker, (snapshot) => snapshots.push(snapshot));
    for (const data of [
      'workbook',
      null,
      { type: 'other' },
      { type: 'workbook' },
      { type: 'workbook', workbook: { tables: 'none' } },
    ]) {
      send(data);
    }
    expect(snapshots).toHaveLength(1);
  });

  it('tells the messages of each side apart', () => {
    expect(isWorkbookMessage({ type: 'workbook', workbook: sampleWorkbook })).toBe(true);
    expect(isWorkbookMessage({ type: 'snapshot', snapshot: {} })).toBe(false);
    expect(isWorkerReply({ type: 'snapshot', snapshot: {} })).toBe(true);
    expect(isWorkerReply({ type: 'rejected', error: {} })).toBe(true);
    expect(isWorkerReply({ type: 'rejected' })).toBe(false);
    expect(isWorkerReply({ type: 'workbook', workbook: sampleWorkbook })).toBe(false);
  });
});

describe('the recompute flash', () => {
  it('lasts as long as the --motion-recompute-duration token', () => {
    expect(tokensCss).toContain(`--motion-recompute-duration: ${String(RECOMPUTE_FLASH_MS)}ms;`);
  });
});
