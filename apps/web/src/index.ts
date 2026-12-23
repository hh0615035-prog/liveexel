// Validates the browser configuration before anything renders (fails fast on bad variables).
import './env.js';
import './styles/tokens.css';
import './styles/app.css';
import { StrictMode, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';

const container = document.getElementById('root');

if (container) {
  createRoot(container).render(
    createElement(StrictMode, null, createElement(App, { path: window.location.pathname })),
  );
}
