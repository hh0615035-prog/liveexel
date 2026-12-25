// Test helpers for the server workbook code: a fake WorkbooksApi whose answers the test scripts,
// and timers the test moves by hand.
import {
  IdempotencyKey,
  RequestId,
  WorkbookId,
  type IdempotencyKey as Key,
  type WorkbookOperationsRequest,
} from '@livetables/contracts';
import type { ApiResult } from '../api/client.js';
import type { WorkbooksApi } from '../api/workbooks.js';
import type { SyncTimers } from './sync.js';

export const SAMPLE_ID: WorkbookId = WorkbookId.parse('sample-workbook');

/** Idempotency keys idempotency-key-0001, idempotency-key-0002, … */
export const counterKeys = (): (() => Key) => {
  let next = 0;
  return () => {
    next += 1;
    return IdempotencyKey.parse(`idempotency-key-${String(next).padStart(4, '0')}`);
  };
};

/** One call of the fake API. */
export type ApiCall =
  | { readonly method: 'list' }
  | { readonly method: 'create'; readonly name: string }
  | { readonly method: 'get'; readonly id: string }
  | { readonly method: 'remove'; readonly id: string }
  | { readonly method: 'values'; readonly id: string; readonly since: number }
  | {
      readonly method: 'sendOperations';
      readonly id: string;
      readonly request: WorkbookOperationsRequest;
      readonly key: Key;
    };

type Handlers = { -readonly [K in keyof WorkbooksApi]?: WorkbooksApi[K] };

/** A promise that never settles: a request still on its way. */
export const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/** A fake WorkbooksApi: every call is recorded, then answered by `handlers` (or never). */
export const fakeWorkbooksApi = (handlers: Handlers = {}) => {
  const calls: ApiCall[] = [];
  const api: WorkbooksApi = {
    list: () => {
      calls.push({ method: 'list' });
      return handlers.list?.() ?? never();
    },
    create: (workbook) => {
      calls.push({ method: 'create', name: workbook.name });
      return handlers.create?.(workbook) ?? never();
    },
    get: (id) => {
      calls.push({ method: 'get', id });
      return handlers.get?.(id) ?? never();
    },
    remove: (id) => {
      calls.push({ method: 'remove', id });
      return handlers.remove?.(id) ?? never();
    },
    sendOperations: (id, request, key) => {
      calls.push({ method: 'sendOperations', id, request: structuredClone(request), key });
      return handlers.sendOperations?.(id, request, key) ?? never();
    },
    values: (id, since) => {
      calls.push({ method: 'values', id, since });
      return handlers.values?.(id, since) ?? never();
    },
  };
  return {
    api,
    calls,
    /** Changes how a method answers from now on. */
    answer: <K extends keyof WorkbooksApi>(method: K, handler: WorkbooksApi[K]) => {
      handlers[method] = handler;
    },
    /** The batches sent, in order. */
    sent: () =>
      calls.filter(
        (call): call is Extract<ApiCall, { method: 'sendOperations' }> =>
          call.method === 'sendOperations',
      ),
  };
};

/** Lets promises that are already settled run their callbacks. */
export const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Timers that run only when the test moves time on. */
export const manualTimers = () => {
  let now = 0;
  let nextHandle = 0;
  const waiting = new Map<number, { readonly at: number; readonly run: () => void }>();
  const timers: SyncTimers = {
    setTimeout: (run, millis) => {
      nextHandle += 1;
      waiting.set(nextHandle, { at: now + millis, run });
      return nextHandle;
    },
    clearTimeout: (handle) => {
      if (typeof handle === 'number') waiting.delete(handle);
    },
  };
  return {
    timers,
    /** How many timers wait. */
    pending: () => waiting.size,
    /** When the next timer runs, from now; undefined when none waits. */
    nextIn: () => {
      const times = [...waiting.values()].map((entry) => entry.at - now);
      return times.length === 0 ? undefined : Math.min(...times);
    },
    /** Moves time on by `millis`, running the timers due, then lets their promises settle. */
    advance: async (millis: number) => {
      now += millis;
      for (const [handle, entry] of [...waiting].sort(([, a], [, b]) => a.at - b.at)) {
        if (entry.at > now || !waiting.has(handle)) continue;
        waiting.delete(handle);
        entry.run();
      }
      await settle();
    },
  };
};

/** A successful answer. */
export const answered = <T>(data: T): Promise<ApiResult<T>> =>
  Promise.resolve({ ok: true, data, requestId: RequestId.parse('req_1') });
