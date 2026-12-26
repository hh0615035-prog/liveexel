// Validates the browser configuration before anything renders (fails fast on bad variables).
import { webEnv } from './env.js';
import '@xyflow/react/dist/style.css';
import './styles/tokens.css';
import './styles/app.css';
import type { Workbook } from '@livetables/contracts';
import { StrictMode, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { translate } from './i18n/translate.js';
import {
  forgetPendingInvitation,
  pathWithInvitation,
  takePendingInvitation,
} from './invitation/pending-invitation.js';
import { DEFAULT_PREFERENCES } from './preferences.js';
import { createSessionSetup } from './session/setup.js';
import { emptyWorkbook } from './workbook/empty-workbook.js';
import { browserIds } from './workbook/identity.js';
import { indexedDbDraftStorage, indexedDbQueueStorage } from './workbook/indexeddb-storage.js';

/**
 * Without a server, the workbook to open (kept in this page only): the sample workbook in
 * development, a new empty one otherwise (production builds leave the sample out at build time).
 */
const localWorkbook = async (): Promise<Workbook> => {
  if (import.meta.env.DEV) {
    const { sampleWorkbook } = await import('./workbook/sample-workbook.js');
    return sampleWorkbook;
  }
  return emptyWorkbook(translate(DEFAULT_PREFERENCES.locale, 'topBar.workbookName'), browserIds);
};

const start = async (): Promise<void> => {
  const container = document.getElementById('root');
  if (!container) return;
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
  createRoot(container).render(
    createElement(
      StrictMode,
      null,
      createElement(App, {
        path: pathWithInvitation(window.location.pathname, invitationToken),
        workbook: session === undefined ? await localWorkbook() : undefined,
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
