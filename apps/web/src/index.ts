// Validates the browser configuration before anything renders (fails fast on bad variables).
import './env.js';
import './styles/tokens.css';
import './styles/app.css';
import type { Workbook } from '@livetables/contracts';
import { StrictMode, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';

/**
 * The workbook to open: the sample workbook in development. Production builds leave the sample
 * out (the branch is removed at build time) and open none until workbooks load from the API.
 */
const initialWorkbook = async (): Promise<Workbook | undefined> => {
  if (!import.meta.env.DEV) return undefined;
  const { sampleWorkbook } = await import('./workbook/sample-workbook.js');
  return sampleWorkbook;
};

const start = async (): Promise<void> => {
  const container = document.getElementById('root');
  if (!container) return;
  const workbook = await initialWorkbook();
  createRoot(container).render(
    createElement(
      StrictMode,
      null,
      createElement(App, { path: window.location.pathname, workbook }),
    ),
  );
};

void start();
