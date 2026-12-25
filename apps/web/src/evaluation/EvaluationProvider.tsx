// Runs the engine for the open workbook in a Web Worker: the workbook goes to the worker after
// every change, and each snapshot that comes back is the evaluation the page shows. For a
// workbook on the server, the errors the server reports for live cells are shown with it.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { WorkbookStore } from '../workbook/store.js';
import type { ServerCellsFeed } from '../workbook/values-poll.js';
import { isWorkerReply, type EvaluationSnapshot, type WorkbookMessage } from './protocol.js';
import {
  EMPTY_VIEW,
  withServerCells,
  withSnapshot,
  withoutFlash,
  type EvaluationView,
} from './view.js';

/** How long a changed cell's flash lasts: `--motion-recompute-duration` in tokens.css. */
export const RECOMPUTE_FLASH_MS = 700;

/** The part of a Web Worker the provider uses. */
export interface EvaluationWorker {
  readonly postMessage: (message: WorkbookMessage) => void;
  readonly addEventListener: (
    type: 'message',
    listener: (event: { readonly data: unknown }) => void,
  ) => void;
  readonly terminate: () => void;
}

/** Starts a worker; undefined where there are no workers (server rendering, tests). */
export type WorkerFactory = () => EvaluationWorker | undefined;

/** The engine's worker in the browser. */
export const browserWorker: WorkerFactory = () => {
  if (typeof Worker === 'undefined') return undefined;
  const worker = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' });
  return {
    postMessage: (message) => {
      worker.postMessage(message);
    },
    addEventListener: (type, listener) => {
      worker.addEventListener(type, listener);
    },
    terminate: () => {
      worker.terminate();
    },
  };
};

/**
 * Sends the store's workbook to the worker now and after every change, and passes each snapshot
 * that comes back to `onSnapshot`. Returns the function that stops it and ends the worker.
 */
export const connectEvaluation = (
  store: WorkbookStore,
  worker: EvaluationWorker,
  onSnapshot: (snapshot: EvaluationSnapshot) => void,
): (() => void) => {
  worker.addEventListener('message', (event) => {
    const reply = event.data;
    if (isWorkerReply(reply) && reply.type === 'snapshot') onSnapshot(reply.snapshot);
  });
  worker.postMessage({ type: 'workbook', workbook: store.getState().workbook });
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.workbook !== previous.workbook) {
      worker.postMessage({ type: 'workbook', workbook: state.workbook });
    }
  });
  return () => {
    unsubscribe();
    worker.terminate();
  };
};

const EvaluationContext = createContext<EvaluationView>(EMPTY_VIEW);

const systemNow = (): number => Date.now();

export function EvaluationProvider({
  store,
  createWorker = browserWorker,
  now = systemNow,
  initialView = EMPTY_VIEW,
  serverFeed,
  children,
}: {
  readonly store: WorkbookStore;
  readonly createWorker?: WorkerFactory;
  /** The time of terminal entries, in milliseconds since the epoch. */
  readonly now?: () => number;
  /** What to show before the worker answers (tests render a known evaluation). */
  readonly initialView?: EvaluationView;
  /** The server's state of live cells (a workbook on the server). */
  readonly serverFeed?: ServerCellsFeed | undefined;
  readonly children: ReactNode;
}) {
  const [view, setView] = useState(initialView);

  // One worker per workbook store; a new workbook starts over.
  useEffect(() => {
    const worker = createWorker();
    if (worker === undefined) return;
    setView(EMPTY_VIEW);
    return connectEvaluation(store, worker, (snapshot) => {
      setView((current) => withSnapshot(current, snapshot, now()));
    });
  }, [store, createWorker, now]);

  // The server's errors and unavailable sources, as they are polled.
  useEffect(() => {
    if (serverFeed === undefined) return;
    return serverFeed.subscribe((cells) => {
      setView((current) => withServerCells(current, cells, now()));
    });
  }, [serverFeed, now]);

  // The flash ends after its animation, so cells drawn again later do not flash again.
  const { generation, flashing } = view;
  useEffect(() => {
    if (flashing.size === 0) return;
    const timer = setTimeout(() => {
      setView((current) => withoutFlash(current, generation));
    }, RECOMPUTE_FLASH_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [generation, flashing]);

  return <EvaluationContext.Provider value={view}>{children}</EvaluationContext.Provider>;
}

/** The open workbook's evaluation (empty outside an EvaluationProvider). */
export const useEvaluation = (): EvaluationView => useContext(EvaluationContext);
