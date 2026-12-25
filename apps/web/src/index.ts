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
import { DEFAULT_PREFERENCES } from './preferences.js';
import { createSessionSetup } from './session/setup.js';
import { emptyWorkbook } from './workbook/empty-workbook.js';
import { browserIds } from './workbook/identity.js';
import { indexedDbDraftStorage, indexedDbStorage } from './workbook/indexeddb-storage.js';
import { loadWorkbook, type LoadResult } from './workbook/persistence.js';
import { startupFrom } from './workbook/startup.js';

/**
 * The workbook to open when the browser has none stored: the sample workbook in development,
 * a new empty one otherwise (production builds leave the sample out at build time).
 */
const freshWorkbook = async (): Promise<() => Workbook> => {
  if (import.meta.env.DEV) {
    const { sampleWorkbook } = await import('./workbook/sample-workbook.js');
    return () => sampleWorkbook;
  }
  return () =>
    emptyWorkbook(translate(DEFAULT_PREFERENCES.locale, 'topBar.workbookName'), browserIds);
};

const start = async (): Promise<void> => {
  const container = document.getElementById('root');
  if (!container) return;
  // With an API configured, every page needs a session; asking for it starts at once. The
  // development login is offered only by development builds.
  const session = createSessionSetup({
    apiUrl: webEnv.VITE_PUBLIC_API_URL,
    fetch: (url, init) => fetch(url, init),
    devLogin: import.meta.env.DEV,
  });
  // The workbook still lives in this browser's IndexedDB (the server does not store it yet).
  const storage = typeof indexedDB === 'undefined' ? undefined : indexedDbStorage(indexedDB);
  const loaded: LoadResult =
    storage === undefined ? { kind: 'unavailable' } : await loadWorkbook(storage);
  const startup = startupFrom(loaded, await freshWorkbook());
  createRoot(container).render(
    createElement(
      StrictMode,
      null,
      createElement(App, {
        path: window.location.pathname,
        workbook: startup.workbook,
        storage: startup.save ? storage : undefined,
        draftStorage:
          startup.save && typeof indexedDB !== 'undefined'
            ? indexedDbDraftStorage(indexedDB)
            : undefined,
        stored: startup.stored,
        initialSaveStatus: startup.status,
        session,
      }),
    ),
  );
};

void start();
