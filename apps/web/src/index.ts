import { StrictMode, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';

const container = document.getElementById('root');

if (container) {
  createRoot(container).render(createElement(StrictMode, null, createElement(App)));
}
