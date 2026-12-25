// A workbook from the server: opened with this device's queued changes, autosaved while it is
// open, with the "no connection" banner and the dialog for changes the server did not take. Its
// values are polled while it is open (worker runs, other people's changes).
import type { IdempotencyKey, WorkbookId } from '@livetables/contracts';
import { browserSaveDelayMillis, syncRetryMillis, valuesPollMillis } from '@livetables/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { useStore } from 'zustand';
import type { ApiFailure } from '../api/failure.js';
import type { WorkbooksApi } from '../api/workbooks.js';
import type { WorkerFactory } from '../evaluation/EvaluationProvider.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { workbookPath } from '../routes.js';
import {
  createSchemaDrafts,
  type DraftStorage,
  type SchemaDrafts,
} from '../schema-editor/drafts.js';
import { ErrorState, LoadingState } from '../ui/states.js';
import { ConnectionBanner } from './ConnectionBanner.js';
import { SyncProblemDialog, type SyncProblem } from './SyncProblemDialog.js';
import { WorkbookView } from './WorkbookView.js';
import type { IdentitySource } from './history.js';
import { keepCopy } from './keep-copy.js';
import type { QueueStorage } from './offline-queue.js';
import { openServerWorkbook } from './open-workbook.js';
import { saveStatusOf, type SaveStatus } from './save-status.js';
import type { WorkbookStore } from './store.js';
import type { SyncStatus, SyncTimers, WorkbookSync } from './sync.js';
import { startValuesPoll, type ValuesPoll } from './values-poll.js';

/** What the app needs to work with workbooks on the server. */
export interface ServerWorkbooks {
  readonly api: WorkbooksApi;
  /** Where changes not confirmed by the server are kept (IndexedDB in the browser). */
  readonly queue: QueueStorage;
  /** Goes to another page (a full page load in the browser). */
  readonly navigate: (path: string) => void;
  readonly timers: SyncTimers;
  /** A new Idempotency-Key for each batch. */
  readonly newKey: () => IdempotencyKey;
}

export interface ServerWorkbookPageProps {
  readonly workbookId: WorkbookId;
  readonly server: ServerWorkbooks;
  readonly identity: IdentitySource;
  readonly draftStorage?: DraftStorage | undefined;
  readonly createWorker: WorkerFactory;
  /** The shell, given the save status to show. */
  readonly renderShell: (saveStatus: SaveStatus) => ReactNode;
}

type Loading =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly error: ApiFailure }
  | {
      readonly kind: 'opened';
      readonly store: WorkbookStore;
      readonly sync: WorkbookSync;
      readonly drafts: SchemaDrafts;
    };

/** The problem to ask the user about, if sending has stopped on one. */
export const syncProblemOf = (status: SyncStatus): SyncProblem | undefined => {
  if (status.kind === 'conflict') return { kind: 'conflict' };
  if (status.kind === 'rejected') return { kind: 'rejected', error: status.error };
  return undefined;
};

interface OpenedProps extends Omit<ServerWorkbookPageProps, 'identity'> {
  readonly store: WorkbookStore;
  readonly sync: WorkbookSync;
  readonly drafts: SchemaDrafts;
  readonly onReload: () => void;
}

function OpenedWorkbook({
  workbookId,
  server,
  draftStorage,
  createWorker,
  renderShell,
  store,
  sync,
  drafts,
  onReload,
}: OpenedProps) {
  const { t } = useI18n();
  const status = useStore(sync, (state) => state.status);
  const [busy, setBusy] = useState(false);
  const [copyError, setCopyError] = useState<ApiFailure | undefined>(undefined);
  const [poll, setPoll] = useState<ValuesPoll | undefined>(undefined);

  // The server's values, every valuesPollMillis while the workbook is open.
  useEffect(() => {
    const started = startValuesPoll({
      api: server.api,
      workbookId,
      sync,
      timers: server.timers,
      intervalMillis: valuesPollMillis,
    });
    setPoll(started);
    return () => {
      started.stop();
    };
  }, [server, workbookId, sync]);

  // Back online: send at once. Leaving the page: send what is waiting.
  useEffect(() => {
    const retry = () => {
      void sync.retry();
    };
    const flush = () => {
      void sync.flush();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('online', retry);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('online', retry);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [sync]);

  const problem = syncProblemOf(status);
  const reload = () => {
    setBusy(true);
    void sync.discard().then(onReload);
  };
  const copy = () => {
    setBusy(true);
    setCopyError(undefined);
    const { workbook } = store.getState();
    void keepCopy(server.api, workbook, t('sync.copyName', { name: workbook.name })).then(
      async (result) => {
        if (!result.ok) {
          setBusy(false);
          setCopyError(result.error);
          return;
        }
        await sync.discard();
        server.navigate(workbookPath(result.id));
      },
    );
  };

  return (
    <WorkbookView
      key={workbookId}
      store={store}
      drafts={drafts}
      draftStorage={draftStorage}
      createWorker={createWorker}
      serverFeed={poll}
    >
      {renderShell(saveStatusOf(status))}
      {status.kind === 'offline' ? (
        <ConnectionBanner
          onRetry={() => {
            void sync.retry();
          }}
        />
      ) : null}
      {problem === undefined ? null : (
        <SyncProblemDialog
          problem={problem}
          busy={busy}
          copyError={copyError}
          onReload={reload}
          onKeepCopy={copy}
        />
      )}
    </WorkbookView>
  );
}

export function ServerWorkbookPage(props: ServerWorkbookPageProps) {
  const { workbookId, server, identity } = props;
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState<Loading>({ kind: 'loading' });

  // Opens the workbook (again after "Try again" or "Reload"); stops autosaving when it closes.
  useEffect(() => {
    let cancelled = false;
    let opened: WorkbookSync | undefined;
    void openServerWorkbook({
      api: server.api,
      queue: server.queue,
      workbookId,
      identity,
      newKey: server.newKey,
      timers: server.timers,
      delayMillis: browserSaveDelayMillis,
      retryMillis: syncRetryMillis,
    }).then((result) => {
      if (cancelled) {
        if (result.kind === 'opened') result.sync.stop();
        return;
      }
      if (result.kind === 'failed') {
        setLoading(result);
        return;
      }
      opened = result.sync;
      setLoading({ ...result, drafts: createSchemaDrafts() });
    });
    return () => {
      cancelled = true;
      opened?.stop();
    };
  }, [workbookId, server, identity, attempt]);

  const again = () => {
    setLoading({ kind: 'loading' });
    setAttempt((count) => count + 1);
  };

  switch (loading.kind) {
    case 'loading':
      return (
        <main className="session-screen" id="main" tabIndex={-1}>
          <LoadingState message="workbook.loading" />
        </main>
      );
    case 'failed':
      return (
        <main className="session-screen" id="main" tabIndex={-1}>
          <ErrorState error={loading.error} onRetry={again} />
        </main>
      );
    case 'opened':
      return (
        <OpenedWorkbook
          {...props}
          store={loading.store}
          sync={loading.sync}
          drafts={loading.drafts}
          onReload={again}
        />
      );
  }
}
