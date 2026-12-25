// An open workbook's providers (store, schema drafts, evaluation) around the shell, and keeping
// its schema drafts in the draft storage.
import { browserSaveDelayMillis } from '@livetables/contracts';
import { useEffect, type ReactNode } from 'react';
import { EvaluationProvider, type WorkerFactory } from '../evaluation/EvaluationProvider.js';
import { SchemaDraftsProvider } from '../schema-editor/context.js';
import {
  keepDrafts,
  loadDrafts,
  type DraftStorage,
  type SchemaDrafts,
} from '../schema-editor/drafts.js';
import { WorkbookProvider } from './WorkbookProvider.js';
import type { ServerCellsFeed } from './values-poll.js';
import type { WorkbookStore } from './store.js';

export interface WorkbookViewProps {
  readonly store: WorkbookStore;
  readonly drafts: SchemaDrafts;
  /** Where unsaved schema drafts are kept (IndexedDB in the browser). Absent: in memory. */
  readonly draftStorage?: DraftStorage | undefined;
  readonly createWorker: WorkerFactory;
  /** The server's state of live cells, for a workbook on the server. */
  readonly serverFeed?: ServerCellsFeed | undefined;
  readonly children: ReactNode;
}

export function WorkbookView({
  store,
  drafts,
  draftStorage,
  createWorker,
  serverFeed,
  children,
}: WorkbookViewProps) {
  // Reads the workbook's stored schema drafts, then keeps them a moment after each change.
  useEffect(() => {
    if (draftStorage === undefined) return;
    const workbookId = store.getState().workbook.id;
    let saver: ReturnType<typeof keepDrafts> | undefined;
    let cancelled = false;
    const flush = () => {
      void saver?.flush();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    void loadDrafts(draftStorage, workbookId).then((entries) => {
      if (cancelled) return;
      // Edits made while loading are newer than the stored drafts, and are saved at once.
      const editedMeanwhile = Object.keys(drafts.getState().entries).length > 0;
      drafts.restore(entries);
      saver = keepDrafts(drafts, draftStorage, workbookId, browserSaveDelayMillis, {
        saveNow: editedMeanwhile,
      });
    });
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      saver?.stop();
    };
  }, [draftStorage, store, drafts]);

  return (
    <WorkbookProvider store={store}>
      <SchemaDraftsProvider drafts={drafts}>
        <EvaluationProvider store={store} createWorker={createWorker} serverFeed={serverFeed}>
          {children}
        </EvaluationProvider>
      </SchemaDraftsProvider>
    </WorkbookProvider>
  );
}
