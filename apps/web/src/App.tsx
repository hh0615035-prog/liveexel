import {
  WorkbookId,
  type IdGenerator,
  type IdempotencyKey,
  type InvitationToken,
  type Workbook,
} from '@livetables/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { DesignPage } from './design/DesignPage.js';
import { browserWorker, type WorkerFactory } from './evaluation/EvaluationProvider.js';
import { useMotion, type Motion } from './motion.js';
import { I18nProvider, useI18n } from './i18n/I18nProvider.js';
import { AcceptInvitationPage } from './invitation/AcceptInvitationPage.js';
import { DraftReviewPage } from './drafts/DraftReviewPage.js';
import { MembersScreen } from './members/MembersPage.js';
import { translate } from './i18n/translate.js';
import { DEFAULT_PREFERENCES, preferenceAttributes, type Preferences } from './preferences.js';
import { routeOf, serverPageOf } from './routes.js';
import { ProxyTesterProvider } from './schema-editor/HttpTest.js';
import { WebhooksApiProvider } from './webhooks/WebhookSection.js';
import { HistoryApiProvider } from './history/CellHistoryDialog.js';
import { AiApiProvider } from './schema-editor/AiSchemaPanel.js';
import { HistoryPage } from './history/HistoryPage.js';
import { SessionGate } from './session/SessionGate.js';
import { SecretsPage } from './secrets/SecretsPage.js';
import { createSecretListStore, type SecretListStore } from './secrets/secret-list.js';
import { SessionProvider, type SessionSetup } from './session/SessionProvider.js';
import {
  createSchemaDrafts,
  type DraftStorage,
  type SchemaDrafts,
} from './schema-editor/drafts.js';
import { AppShell, MAIN_ID } from './shell/AppShell.js';
import { DegradationBanner } from './shell/DegradationBanner.js';
import { useServiceBanner, type ServiceStatusSource } from './shell/service-status.js';
import { SettingsDialog } from './shell/SettingsDialog.js';
import { TopBar } from './shell/TopBar.js';
import { TooltipProvider } from './ui/Tooltip.js';
import { ServerWorkbookPage, type ServerWorkbooks } from './workbook/ServerWorkbookPage.js';
import { WorkbookView } from './workbook/WorkbookView.js';
import { emptyWorkbook } from './workbook/empty-workbook.js';
import type { IdentitySource } from './workbook/history.js';
import { browserIdempotencyKey, browserIdentity, browserIds } from './workbook/identity.js';
import { memoryQueueStorage, type QueueStorage } from './workbook/offline-queue.js';
import type { SaveStatus } from './workbook/save-status.js';
import { createWorkbookStore, type WorkbookStore } from './workbook/store.js';
import { browserTimers, type SyncTimers } from './workbook/sync.js';
import { WorkbookListPage } from './workbooks/WorkbookListPage.js';
import { createWorkbookListStore, type WorkbookListStore } from './workbooks/workbook-list.js';

/** How long the pointer rests on a control before its tooltip shows. */
const TOOLTIP_DELAY_MS = 400;

/** Without a server nothing is saved, and the top bar says so. */
const NOT_SAVED: SaveStatus = { kind: 'notSaved' };

/** The app's grid gets one more row on top while the degradation banner shows. */
export const appClassName = (fullPage: boolean, withBanner: boolean): string =>
  fullPage ? 'app app--page' : withBanner ? 'app app--with-banner' : 'app';

const browserNavigate = (path: string) => {
  window.location.assign(path);
};

export interface AppProps {
  /** The URL path, which picks the page. */
  readonly path: string;
  readonly initialPreferences?: Preferences;
  /** Keeps changed preferences for the next page. Absent: they last until the page closes. */
  readonly savePreferences?: (preferences: Preferences) => void;
  readonly initialTerminalOpen?: boolean;
  /**
   * Without a server: the workbook to open, kept in this page only. Absent: none is loaded until
   * "New workbook" creates one. With a server, workbooks come from the server instead.
   */
  readonly workbook?: Workbook | undefined;
  /** Where the schema editor keeps unsaved drafts (IndexedDB in the browser). Absent: in memory. */
  readonly draftStorage?: DraftStorage | undefined;
  /**
   * Where changes the server has not confirmed yet are kept (IndexedDB in the browser), so edits
   * made offline are sent later. Absent: in memory.
   */
  readonly queueStorage?: QueueStorage | undefined;
  /** IDs and timestamps of the operations the workbook store and the canvas create. */
  readonly identity?: IdentitySource;
  /** IDs of the tables, rows, columns and cells the canvas and table views create. */
  readonly newId?: IdGenerator;
  /** A new Idempotency-Key for each batch of changes sent to the server. */
  readonly newKey?: () => IdempotencyKey;
  /** Timers of the autosave (the real clock in the browser). */
  readonly timers?: SyncTimers;
  /** Goes to another page (a full page load in the browser). */
  readonly navigate?: (path: string) => void;
  /** Starts the engine's worker (a Web Worker in the browser; none on the server). */
  readonly createWorker?: WorkerFactory;
  /**
   * Sign-in through the API: every page then needs a session, and the login page shows without
   * one; workbooks are then listed, loaded and saved on the server. Absent (no API configured):
   * no sign-in, and the workbook lives in this page only.
   */
  readonly session?: SessionSetup | undefined;
  /**
   * The token of an invitation link waiting to be accepted (kept in the tab while signing in,
   * P39); shown at the invitation path.
   */
  readonly invitationToken?: InvitationToken | undefined;
  /** Forgets that token (accepted, or put aside). */
  readonly forgetInvitation?: () => void;
  /**
   * Where the operator's degradation banner comes from (the API's GET /status, P48). Absent:
   * no banner (no API configured).
   */
  readonly serviceStatus?: ServiceStatusSource | undefined;
}

/** A workbook kept in this page only (no server): its store and schema drafts. */
interface LocalWorkbook {
  readonly store: WorkbookStore;
  readonly drafts: SchemaDrafts;
}

/**
 * A server page without a workbook (the workbook list, the secrets, the members, an invitation):
 * the top bar (its menu leads to the list, the secrets and the members, settings, sign out) and the settings dialog around `children`.
 */
function ServerScreen({
  preferences,
  onPreferencesChange,
  motion,
  children,
}: {
  readonly preferences: Preferences;
  readonly onPreferencesChange: (preferences: Preferences) => void;
  readonly motion: Motion;
  readonly children: ReactNode;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { t } = useI18n();
  return (
    <>
      {/* Every page here has its <main> at #main (P49: keyboard users skip the top bar). */}
      <a className="skip-link" href={`#${MAIN_ID}`}>
        {t('app.skipToMain')}
      </a>
      <TopBar
        showWorkbookName={false}
        showWorkbookList
        onOpenSettings={() => {
          setSettingsOpen(true);
        }}
      />
      {children}
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        preferences={preferences}
        onPreferencesChange={onPreferencesChange}
        motion={motion}
      />
    </>
  );
}

export function App({
  path,
  initialPreferences = DEFAULT_PREFERENCES,
  savePreferences = () => undefined,
  initialTerminalOpen = true,
  workbook,
  draftStorage,
  queueStorage,
  identity = browserIdentity,
  newId = browserIds,
  newKey = browserIdempotencyKey,
  timers = browserTimers,
  navigate = browserNavigate,
  createWorker = browserWorker,
  session,
  invitationToken,
  forgetInvitation = () => undefined,
  serviceStatus,
}: AppProps) {
  const [preferences, setPreferences] = useState(initialPreferences);
  const onPreferencesChange = (next: Preferences) => {
    setPreferences(next);
    savePreferences(next);
  };
  const banner = useServiceBanner(serviceStatus);
  const [maker] = useState(() => ({ identity, newId }));
  const workbooksApi = session?.workbooks;
  // With a server: its workbook routes, the offline queue, and how to move between pages.
  const [server] = useState<ServerWorkbooks | undefined>(() =>
    workbooksApi === undefined
      ? undefined
      : {
          api: workbooksApi,
          queue: queueStorage ?? memoryQueueStorage().storage,
          navigate,
          timers,
          newKey,
        },
  );
  const [listStore] = useState<WorkbookListStore | undefined>(() =>
    server === undefined
      ? undefined
      : createWorkbookListStore({ api: server.api, queue: server.queue, newId }),
  );
  const secretsApi = session?.secrets;
  const [secretsStore] = useState<SecretListStore | undefined>(() =>
    secretsApi === undefined ? undefined : createSecretListStore({ api: secretsApi, newKey }),
  );
  // Without a server: the workbook's store, created once, and again only for a new workbook.
  const [local, setLocal] = useState<LocalWorkbook | undefined>(() =>
    server !== undefined || workbook === undefined
      ? undefined
      : { store: createWorkbookStore(workbook, identity), drafts: createSchemaDrafts() },
  );
  const { locale } = preferences;
  const motion = useMotion(preferences.animations);

  // The document's language and title follow the chosen locale.
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = translate(locale, 'app.name');
  }, [locale]);

  const onNewWorkbook = () => {
    const workspaceId = local?.store.getState().workbook.workspaceId;
    const fresh = emptyWorkbook(translate(locale, 'topBar.workbookName'), newId, workspaceId);
    setLocal({ store: createWorkbookStore(fresh, identity), drafts: createSchemaDrafts() });
  };

  const shell = (saveStatus: SaveStatus, extra: { readonly serverMode: boolean }) => (
    <AppShell
      preferences={preferences}
      onPreferencesChange={onPreferencesChange}
      initialTerminalOpen={initialTerminalOpen}
      maker={maker}
      {...(extra.serverMode ? { showWorkbookList: true } : { onNewWorkbook })}
      saveStatus={saveStatus}
      motion={motion}
    />
  );

  let page: ReactNode;
  let fullPage = false;
  if (server === undefined || listStore === undefined) {
    const route = routeOf(path);
    fullPage = route === 'design';
    page =
      route === 'design' ? (
        <DesignPage preferences={preferences} />
      ) : local === undefined ? (
        shell(NOT_SAVED, { serverMode: false })
      ) : (
        <WorkbookView
          store={local.store}
          drafts={local.drafts}
          draftStorage={draftStorage}
          createWorker={createWorker}
        >
          {shell(NOT_SAVED, { serverMode: false })}
        </WorkbookView>
      );
  } else {
    const serverPage = serverPageOf(path);
    const workbookId =
      serverPage.kind === 'workbook' ? WorkbookId.safeParse(serverPage.id) : undefined;
    const reviewedId =
      serverPage.kind === 'drafts' ? WorkbookId.safeParse(serverPage.id) : undefined;
    const historyId =
      serverPage.kind === 'history' ? WorkbookId.safeParse(serverPage.id) : undefined;
    const historyApi = session?.history;
    const draftsApi = session?.drafts;
    if (serverPage.kind === 'design') {
      fullPage = true;
      page = <DesignPage preferences={preferences} />;
    } else if (workbookId?.success === true) {
      page = (
        <ServerWorkbookPage
          workbookId={workbookId.data}
          server={server}
          identity={identity}
          draftStorage={draftStorage}
          createWorker={createWorker}
          renderShell={(status) => shell(status, { serverMode: true })}
        />
      );
    } else {
      const screen = { preferences, onPreferencesChange, motion };
      const membersApi = session?.members;
      page =
        serverPage.kind === 'secrets' && secretsStore !== undefined ? (
          <ServerScreen {...screen}>
            <SecretsPage store={secretsStore} />
          </ServerScreen>
        ) : reviewedId?.success === true && draftsApi !== undefined ? (
          <ServerScreen {...screen}>
            <DraftReviewPage api={draftsApi} workbookId={reviewedId.data} newKey={newKey} />
          </ServerScreen>
        ) : historyId?.success === true && historyApi !== undefined ? (
          <ServerScreen {...screen}>
            <HistoryPage api={historyApi} workbookId={historyId.data} newKey={newKey} />
          </ServerScreen>
        ) : serverPage.kind === 'members' && membersApi !== undefined ? (
          <ServerScreen {...screen}>
            <MembersScreen api={membersApi} newKey={newKey} />
          </ServerScreen>
        ) : serverPage.kind === 'invitation' && membersApi !== undefined ? (
          <ServerScreen {...screen}>
            <AcceptInvitationPage
              api={membersApi}
              token={invitationToken}
              forget={forgetInvitation}
              navigate={server.navigate}
            />
          </ServerScreen>
        ) : (
          <ServerScreen {...screen}>
            <WorkbookListPage store={listStore} navigate={server.navigate} />
          </ServerScreen>
        );
    }
  }

  return (
    <I18nProvider locale={locale}>
      <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
        <div
          className={appClassName(fullPage, banner !== null)}
          {...preferenceAttributes(preferences)}
          data-animations={motion.animate ? 'on' : 'off'}
        >
          <DegradationBanner text={banner} />
          {session === undefined ? (
            page
          ) : (
            <SessionProvider setup={session}>
              <ProxyTesterProvider value={session.proxy}>
                <WebhooksApiProvider value={session.webhooks}>
                  <HistoryApiProvider value={session.history}>
                    <AiApiProvider value={session.ai}>
                      <SessionGate>{page}</SessionGate>
                    </AiApiProvider>
                  </HistoryApiProvider>
                </WebhooksApiProvider>
              </ProxyTesterProvider>
            </SessionProvider>
          )}
        </div>
      </TooltipProvider>
    </I18nProvider>
  );
}
