// Entry point of the site pages (home/, terms/ and privacy/index.html, P49). The page to show is
// named by the root element's data-site-page attribute.
import '../styles/tokens.css';
import '../styles/app.css';
import { StrictMode, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { browserPreferenceStorage, createPreferenceStore } from '../preferences-storage.js';
import { browserLocale } from '../public/locale.js';
import { SITE_PAGES } from './pages.js';
import { SiteApp } from './SiteApp.js';

const container = document.getElementById('root');
const page = SITE_PAGES.find((candidate) => candidate.id === container?.dataset['sitePage']);
if (container !== null && page !== undefined) {
  const preferences = createPreferenceStore(
    browserPreferenceStorage(),
    browserLocale(navigator.languages),
  );
  createRoot(container).render(
    createElement(
      StrictMode,
      null,
      createElement(SiteApp, {
        page: page.id,
        initialLocale: preferences.load().locale,
        saveLocale: preferences.saveLocale,
      }),
    ),
  );
}
