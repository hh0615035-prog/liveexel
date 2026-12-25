import { browserSaveDelayMillis, type IdGenerator, type Workbook } from '@livetables/contracts';
import { useEffect, useState } from 'react';
import { DesignPage } from './design/DesignPage.js';
import {
  EvaluationProvider,
  browserWorker,
  type WorkerFactory,
} from './evaluation/EvaluationProvider.js';
import { useMotion } from './motion.js';
import { I18nProvider } from './i18n/I18nProvider.js';
import { translate } from './i18n/translate.js';
import { DEFAULT_PREFERENCES, preferenceAttributes, type Preferences } from './preferences.js';
import { routeOf } from './routes.js';
import { SchemaDraftsProvider } from './schema-editor/context.js';
import { SessionGate } from './session/SessionGate.js';
import { SessionProvider, type SessionSetup } from './session/SessionProvider.js';
import {
  createSchemaDrafts,
  keepDrafts,
  loadDrafts,
  type DraftStorage,
  type SchemaDrafts,
} from './schema-editor/drafts.js';
import { AppShell } from './shell/AppShell.js';
import { TooltipProvider } from './ui/Tooltip.js';
import { WorkbookProvider } from './workbook/WorkbookProvider.js';
import { emptyWorkbook } from './workbook/empty-workbook.js';
import type { IdentitySource } from './workbook/history.js';
import { browserIdentity, browserIds } from './workbook/identity.js';
import { autoSave, type SaveStatus, type WorkbookStorage } from './workbook/persistence.js';
import { createWorkbookStore, type WorkbookStore } from './workbook/store.js';

/** How long the pointer rests on a control before its tooltip shows. */
const TOOLTIP_DELAY_MS = 400;

const IDLE: SaveStatus = { kind: 'idle' };

export interface AppProps {
  /** The URL path, which picks the page. */
  readonly path: string;
  readonly initialPreferences?: Preferences;
  readonly initialTerminalOpen?: boolean;
  /** The workbook to open. Absent: none is loaded until "New workbook" creates one. */
  readonly workbook?: Workbook | undefined;
  /** Where the workbook is saved (IndexedDB in the browser). Absent: it is not saved. */
  readonly storage?: WorkbookStorage | undefined;
  /** Where the schema editor keeps unsaved drafts (IndexedDB in the browser). Absent: in memory. */
  readonly draftStorage?: DraftStorage | undefined;
  /** Whether `workbook` is already the stored one; when not, it is saved at once. */
  readonly stored?: boolean;
  /** What to report about saving at start (such as a stored workbook that could not be read). */
  readonly initialSaveStatus?: SaveStatus;
  /** IDs and timestamps of the operations the workbook store and the canvas create. */
  readonly identity?: IdentitySource;
  /** IDs of the tables, rows, columns and cells the canvas and table views create. */
  readonly newId?: IdGenerator;
  /** Starts the engine's worker (a Web Worker in the browser; none on the server). */
  readonly createWorker?: WorkerFactory;
  /**
   * Sign-in through the API: every page then needs a session, and the login page shows without
   * one. Absent (no API configured): no sign-in.
   */
  readonly session?: SessionSetup | undefined;
}

/** The open workbook's store and schema drafts, and whether it is already in storage. */
interface OpenWorkbook {
  readonly store: WorkbookStore;
  readonly drafts: SchemaDrafts;
  readonly stored: boolean;
}

export function App({
  path,
  initialPreferences = DEFAULT_PREFERENCES,
  initialTerminalOpen = true,
  workbook,
  storage,
  draftStorage,
  stored = true,
  initialSaveStatus = IDLE,
  identity = browserIdentity,
  newId = browserIds,
  createWorker = browserWorker,
  session,
}: AppProps) {
  const [preferences, setPreferences] = useState(initialPreferences);
  const [maker] = useState(() => ({ identity, newId }));
  // The open workbook's store: created once, and again only for a new workbook.
  const [open, setOpen] = useState<OpenWorkbook | undefined>(() =>
    workbook === undefined
      ? undefined
      : { store: createWorkbookStore(workbook, identity), drafts: createSchemaDrafts(), stored },
  );
  const [saveStatus, setSaveStatus] = useState(initialSaveStatus);
  const { locale } = preferences;
  const motion = useMotion(preferences.animations);

  // The document's language and title follow the chosen locale.
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = translate(locale, 'app.name');
  }, [locale]);

  // Saves the workbook a moment after each change, and before the page goes away.
  useEffect(() => {
    if (storage === undefined || open === undefined) return;
    const saver = autoSave(open.store, storage, {
      delayMillis: browserSaveDelayMillis,
      onStatus: setSaveStatus,
      saveNow: !open.stored,
    });
    const flush = () => {
      void saver.flush();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      saver.stop();
    };
  }, [storage, open]);

  // Reads the workbook's stored schema drafts, then keeps them a moment after each change.
  useEffect(() => {
    if (draftStorage === undefined || open === undefined) return;
    const workbookId = open.store.getState().workbook.id;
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
      const editedMeanwhile = Object.keys(open.drafts.getState().entries).length > 0;
      open.drafts.restore(entries);
      saver = keepDrafts(open.drafts, draftStorage, workbookId, browserSaveDelayMillis, {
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
  }, [draftStorage, open]);

  const onNewWorkbook = () => {
    const workspaceId = open?.store.getState().workbook.workspaceId;
    const fresh = emptyWorkbook(translate(locale, 'topBar.workbookName'), newId, workspaceId);
    setOpen({
      store: createWorkbookStore(fresh, identity),
      drafts: createSchemaDrafts(),
      stored: false,
    });
  };

  const route = routeOf(path);
  const shell = (
    <AppShell
      preferences={preferences}
      onPreferencesChange={setPreferences}
      initialTerminalOpen={initialTerminalOpen}
      maker={maker}
      onNewWorkbook={onNewWorkbook}
      saveStatus={saveStatus}
      motion={motion}
    />
  );
  const page =
    route === 'design' ? (
      <DesignPage preferences={preferences} />
    ) : open === undefined ? (
      shell
    ) : (
      <WorkbookProvider store={open.store}>
        <SchemaDraftsProvider drafts={open.drafts}>
          <EvaluationProvider store={open.store} createWorker={createWorker}>
            {shell}
          </EvaluationProvider>
        </SchemaDraftsProvider>
      </WorkbookProvider>
    );
  return (
    <I18nProvider locale={locale}>
      <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
        <div
          className={route === 'design' ? 'app app--page' : 'app'}
          {...preferenceAttributes(preferences)}
          data-animations={motion.animate ? 'on' : 'off'}
        >
          {session === undefined ? (
            page
          ) : (
            <SessionProvider setup={session}>
              <SessionGate>{page}</SessionGate>
            </SessionProvider>
          )}
        </div>
      </TooltipProvider>
    </I18nProvider>
  );
}
