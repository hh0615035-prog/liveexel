import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';

describe('App', () => {
  it('renders an empty main landmark', () => {
    expect(renderToStaticMarkup(<App />)).toBe('<main></main>');
  });
});
