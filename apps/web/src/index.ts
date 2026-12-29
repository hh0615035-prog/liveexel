// Validates the browser configuration before anything renders (fails fast on bad variables).
import { webEnv } from './env.js';
import '@xyflow/react/dist/style.css';
import './styles/tokens.css';
import './styles/app.css';
import { publicLinkTokenOf, type Workbook } from '@livetables/contracts';
import { StrictMode, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { createApiClient, type ApiClient } from './api/client.js';
import { observabilityApi, type ObservabilityApi } from './api/observability.js';
import { publicViewApi } from './api/public-links.js';
import { createErrorReporter, installErrorHandlers } from './errors/error-reporter.js';
import { translate, type Locale } from './i18n/translate.js';
import {
  forgetPendingInvitation,
  pathWithInvitation,
  takePendingInvitation,
} from './invitation/pending-invitation.js';
import { browserPreferenceStorage, createPreferenceStore } from './preferences-storage.js';
import { PublicApp } from './public/PublicApp.js';
import { browserLocale } from './public/locale.js';
import { addRobotsMeta } from './public/robots.js';
import { isPublicViewPath } from './routes.js';
import { createSessionSetup } from './session/setup.js';
import { emptyWorkbook } from './workbook/empty-workbook.js';
import { browserIds } from './workbook/identity.js';
import { indexedDbDraftStorage, indexedDbQueueStorage } from './workbook/indexeddb-storage.js';

/**
 * Without a server, the workbook to open (kept in this page only): the sample workbook in
 * development, a new empty one otherwise (production builds leave the sample out at build time).
 */
const localWorkbook = async (locale: Locale): Promise<Workbook> => {
  if (import.meta.env.DEV) {
    const { sampleWorkbook } = await import('./workbook/sample-workbook.js');
    return sampleWorkbook;
  }
  return emptyWorkbook(translate(locale, 'topBar.workbookName'), browserIds);
};

/**
 * Error tracking and the degradation banner (P48), with an API only. Their requests carry no
 * cookies: neither needs the session. Reports go to the API only, never to a third party.
 */
const observabilityOf = (apiUrl: string) => {
  const client: ApiClient = createApiClient({
    baseUrl: apiUrl,
    fetch: (url, init) => fetch(url, init),
    credentials: 'omit',
  });
  const api: ObservabilityApi = observabilityApi(client);
  const reporter = createErrorReporter({
    send: (report) => api.reportError(report),
    pathname: () => window.location.pathname,
    now: () => new Date(),
  });
  installErrorHandlers(window, reporter);
  return {
    api,
    /** React's render errors: reported, then passed on as the browser reports them by default. */
    rootOptions: {
      onUncaughtError: (error: unknown) => {
        reporter.report(error, 'render');
        window.reportError(error);
      },
      onCaughtError: (error: unknown) => {
        reporter.report(error, 'render');
      },
    },
  };
};

const start = async (): Promise<void> => {
  const container = document.getElementById('root');
  if (!container) return;
  const observability =
    webEnv.VITE_PUBLIC_API_URL === undefined
      ? undefined
      : observabilityOf(webEnv.VITE_PUBLIC_API_URL);
  const rootOptions = observability?.rootOptions;
  const preferences = createPreferenceStore(
    browserPreferenceStorage(),
    browserLocale(navigator.languages),
  );
  const initialPreferences = preferences.load();
  // A public view link (P40): no session at all, the API asked without cookies, and the page
  // kept out of search engines. Its token stays in the fragment (never sent to a server).
  const apiUrl = webEnv.VITE_PUBLIC_API_URL;
  if (apiUrl !== undefined && isPublicViewPath(window.location.pathname)) {
    addRobotsMeta(document);
    const client = createApiClient({
      baseUrl: apiUrl,
      fetch: (url, init) => fetch(url, init),
      credentials: 'omit',
    });
    createRoot(container, rootOptions).render(
      createElement(
        StrictMode,
        null,
        createElement(PublicApp, {
          api: publicViewApi(client),
          token: publicLinkTokenOf(window.location.hash),
          initialLocale: initialPreferences.locale,
          saveLocale: preferences.saveLocale,
          serviceStatus: observability?.api,
        }),
      ),
    );
    return;
  }
  // With an API configured, every page needs a session; asking for it starts at once. The
  // development login is offered only by development builds. Workbooks then live on the server.
  const session = createSessionSetup({
    apiUrl: webEnv.VITE_PUBLIC_API_URL,
    fetch: (url, init) => fetch(url, init),
    devLogin: import.meta.env.DEV,
  });
  // An invitation link's token (in the fragment) is kept in this tab until it is accepted, also
  // across a single sign-on; sessionStorage may be unavailable (then only the link itself works).
  let invitationToken;
  let forgetInvitation = (): void => undefined;
  try {
    const storage = window.sessionStorage;
    invitationToken = takePendingInvitation(window.location, storage, () => {
      window.history.replaceState(null, '', window.location.pathname);
    });
    forgetInvitation = () => {
      forgetPendingInvitation(storage);
    };
  } catch {
    invitationToken = undefined;
  }
  // IndexedDB keeps changes the server has not confirmed (sent later) and schema drafts.
  const hasIndexedDb = typeof indexedDB !== 'undefined';
  createRoot(container, rootOptions).render(
    createElement(
      StrictMode,
      null,
      createElement(App, {
        serviceStatus: observability?.api,
        path: pathWithInvitation(window.location.pathname, invitationToken),
        initialPreferences,
        savePreferences: preferences.save,
        workbook:
          session === undefined ? await localWorkbook(initialPreferences.locale) : undefined,
        draftStorage: hasIndexedDb ? indexedDbDraftStorage(indexedDB) : undefined,
        queueStorage: hasIndexedDb ? indexedDbQueueStorage(indexedDB) : undefined,
        session,
        invitationToken,
        forgetInvitation,
      }),
    ),
  );
};

void start();
