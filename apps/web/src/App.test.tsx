import { ErrorCode } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { ERROR_TEXT } from './errors/describe-error.js';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { DESIGN_TOKENS } from './design/tokens.js';
import { MESSAGES, translate, type MessageKey } from './i18n/translate.js';
import { DEFAULT_PREFERENCES, DENSITIES, type Preferences } from './preferences.js';
import { STATUSES } from './ui/StatusBadge.js';
import { sampleWorkbook } from './workbook/sample-workbook.js';

const render = (path: string, preferences: Partial<Preferences> = {}, terminalOpen = true) =>
  renderToStaticMarkup(
    <App
      path={path}
      initialPreferences={{ ...DEFAULT_PREFERENCES, ...preferences }}
      initialTerminalOpen={terminalOpen}
    />,
  );

/** Message keys never reach the page as text: every string is translated. */
const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

const count = (html: string, part: string) => html.split(part).length - 1;

describe('App shell', () => {
  const html = render('/');

  it('has a top bar, a labelled left panel, one main area and the terminal panel', () => {
    expect(count(html, '<header class="top-bar"')).toBe(1);
    expect(html).toContain(
      `<aside class="left-panel" aria-label="${translate('en', 'leftPanel.label')}"`,
    );
    expect(count(html, '<main ')).toBe(1);
    expect(html).toMatch(/<main class="main-area" id="main" tabindex="-1">/);
    expect(html).toMatch(/<section class="terminal" aria-labelledby="[^"]+">/);
  });

  it('starts with a skip link to the main area', () => {
    expect(html).toMatch(
      new RegExp(
        `^<div class="app"[^>]*><a class="skip-link" href="#main">${translate('en', 'app.skipToMain')}</a>`,
      ),
    );
  });

  it('sets the preference data attributes on the app root', () => {
    expect(render('/', { density: 'spacious', dataFont: 'sans', dataFontSize: 16 })).toMatch(
      /^<div class="app" data-density="spacious" data-font-data="sans" data-font-data-size="16" data-animations="on">/,
    );
  });

  it('turns animations off on the app root when the setting says so', () => {
    expect(render('/', { animations: 'off' })).toMatch(
      /^<div class="app"[^>]* data-animations="off">/,
    );
  });

  it('names every icon button (the name doubles as its tooltip)', () => {
    for (const key of ['topBar.settings', 'topBar.menu', 'terminal.hide'] as const) {
      expect(html).toContain(`aria-label="${translate('en', key)}"`);
    }
    // Icons are decorative.
    expect(count(html, '<svg')).toBe(
      count(
        html,
        '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"',
      ),
    );
  });

  it('opens the main menu from a button that says it has a menu', () => {
    expect(html).toMatch(
      new RegExp(
        `<button [^>]*aria-label="${translate('en', 'topBar.menu')}"[^>]*aria-haspopup="menu" aria-expanded="false"`,
      ),
    );
  });

  it('shows the workbook sections as tabs with the first one selected', () => {
    expect(html).toMatch(
      new RegExp(`role="tablist"[^>]*aria-label="${translate('en', 'leftPanel.tabs.label')}"`),
    );
    expect(count(html, 'role="tab"')).toBe(2);
    expect(html).toMatch(/role="tab" aria-selected="true"[^>]*>Tables</);
    expect(html).toContain(translate('en', 'leftPanel.tables.empty'));
  });

  it('shows an expanded terminal whose toggle controls its body', () => {
    const toggle =
      /<button type="button" class="button button--icon" aria-label="Hide terminal \(Ctrl\+`\)" aria-expanded="true" aria-controls="([^"]+)"/.exec(
        html,
      );
    expect(toggle).not.toBeNull();
    const bodyId = toggle?.[1] ?? '';
    expect(html).toContain(`<div class="terminal__body" id="${bodyId}" role="log">`);
    expect(html).toContain(translate('en', 'terminal.empty'));
  });

  it('collapses the terminal body, keeping its header', () => {
    const collapsed = render('/', {}, false);
    expect(collapsed).toContain(
      `aria-label="${translate('en', 'terminal.show')}" aria-expanded="false"`,
    );
    expect(collapsed).toMatch(/<div class="terminal__body" id="[^"]+" role="log" hidden="">/);
    expect(collapsed).toContain(`>${translate('en', 'terminal.title')}</h2>`);
  });

  it('renders no raw message keys', () => {
    expect(leakedKeys(html)).toEqual([]);
  });

  it('uses the shared empty state in every empty area', () => {
    for (const key of ['leftPanel.tables.empty', 'main.canvas.empty', 'terminal.empty'] as const) {
      expect(html).toContain(
        `<div class="state state--empty"><p class="state__title">${translate('en', key)}</p></div>`,
      );
    }
  });

  it.each(['ru', 'es'] as const)('renders in %s', (locale) => {
    const localized = render('/', { locale });
    const visible: MessageKey[] = [
      'app.name',
      'leftPanel.tabs.tables',
      'main.canvas.empty',
      'terminal.title',
    ];
    for (const key of visible) expect(localized).toContain(translate(locale, key));
    expect(localized).not.toContain(translate('en', 'main.canvas.empty'));
    expect(leakedKeys(localized)).toEqual([]);
  });

  it('treats unknown paths as the workbook', () => {
    expect(render('/nowhere')).toBe(html);
  });

  it('without a loaded workbook names it untitled', () => {
    expect(html).toContain(
      `<span class="top-bar__workbook">${translate('en', 'topBar.workbookName')}</span>`,
    );
  });
});

describe('App with a loaded workbook', () => {
  const html = renderToStaticMarkup(
    <App path="/" initialPreferences={DEFAULT_PREFERENCES} workbook={sampleWorkbook} />,
  );

  it('shows the workbook name from the store in the top bar', () => {
    expect(html).toContain('<span class="top-bar__workbook">Sample order</span>');
    expect(html).not.toContain(translate('en', 'topBar.workbookName'));
  });

  it('keeps the rest of the shell as it is', () => {
    // Only the tables tab and the main area change; generated ids are numbered differently.
    const withoutIds = (part: string) => part.replace(/_R_\w+_/g, '');
    const before = (page: string) => withoutIds(page.slice(0, page.indexOf('role="tabpanel"')));
    const after = (page: string) => withoutIds(page.slice(page.indexOf('</main>')));
    const empty = render('/');
    const named = html.replace('Sample order', translate('en', 'topBar.workbookName'));
    expect(before(named).length).toBeGreaterThan(500);
    expect(before(named)).toBe(before(empty));
    expect(after(named).length).toBeGreaterThan(500);
    expect(after(named)).toBe(after(empty));
  });

  it('lists the tables in the left panel, none marked current until one is picked', () => {
    expect(html).toContain(
      `<ul class="table-list" aria-label="${translate('en', 'leftPanel.tables.list')}">`,
    );
    expect(html).toContain('<button type="button" class="table-list__item">Prices</button>');
    expect(html).toContain('<button type="button" class="table-list__item">Order</button>');
    expect(count(html, 'aria-current=')).toBe(0);
  });

  it('shows the canvas in the main area (its tables render once it is measured)', () => {
    expect(html).not.toContain(translate('en', 'main.canvas.empty'));
    expect(html).toContain(
      `<div class="canvas__toolbar" role="toolbar" aria-label="${translate('en', 'canvas.toolbar')}">`,
    );
    expect(html).toContain(`aria-label="${translate('en', 'canvas.viewport')}"`);
    // Server rendering has no viewport size, so no table is in view yet.
    expect(count(html, 'class="table-frame"')).toBe(0);
    expect(leakedKeys(html)).toEqual([]);
  });

  it('says nothing about saving until there is something to say', () => {
    expect(html).toContain('<p class="top-bar__save" role="status"></p>');
  });

  it('reports a stored workbook it could not open as a problem, in words', () => {
    const page = renderToStaticMarkup(
      <App
        path="/"
        initialPreferences={DEFAULT_PREFERENCES}
        workbook={sampleWorkbook}
        initialSaveStatus={{ kind: 'unreadable' }}
      />,
    );
    expect(page).toContain(
      `<p class="top-bar__save top-bar__save--problem" role="status">${translate('en', 'save.unreadable')}</p>`,
    );
  });

  it('a workbook name that looks like markup is shown as text', () => {
    const named = { ...sampleWorkbook, name: '<b>Q1</b>' };
    expect(
      renderToStaticMarkup(
        <App path="/" workbook={named} initialPreferences={DEFAULT_PREFERENCES} />,
      ),
    ).toContain('<span class="top-bar__workbook">&lt;b&gt;Q1&lt;/b&gt;</span>');
  });
});

describe('design page', () => {
  const html = render('/design');

  it('is its own page with one main landmark and a title', () => {
    expect(html).toMatch(/^<div class="app app--page"/);
    expect(count(html, '<main ')).toBe(1);
    expect(html).toContain(`<h1>${translate('en', 'design.title')}</h1>`);
    expect(html).toContain(`<a href="/">${translate('en', 'design.back')}</a>`);
    expect(html).not.toContain('class="top-bar"');
  });

  it('shows every design token with its use', () => {
    for (const token of DESIGN_TOKENS) {
      expect(html).toContain(`<th scope="row"><code>${token.name}</code></th>`);
      expect(html).toContain(translate('en', token.use, token.useParams));
    }
  });

  it('previews tokens through the variables themselves', () => {
    expect(html).toContain('style="background:var(--color-accent)"');
    expect(html).toContain('style="width:var(--space-4)"');
    expect(html).toContain('style="border-radius:var(--radius-large)"');
    expect(html).toContain('style="box-shadow:var(--shadow-raised)"');
    expect(html).toContain('style="font-family:var(--font-data)"');
    expect(html).toContain('style="font-size:var(--font-data-size)"');
  });

  it('shows the three density presets side by side', () => {
    for (const density of DENSITIES) {
      expect(html).toContain(`data-density="${density}"`);
    }
  });

  it('shows the shared components', () => {
    for (const status of STATUSES) expect(html).toContain(`status-badge--${status}`);
    expect(html).toContain(translate('en', 'design.components.openDialog'));
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain(translate('en', 'design.components.tooltipTrigger'));
    expect(count(html, 'role="tab"')).toBe(2);
    expect(html).toContain('class="button button--primary"');
  });

  it('shows the loading, empty and error states, and an error message for every code', () => {
    expect(html).toContain('class="state state--loading" role="status"');
    expect(html).toContain('class="state state--empty"');
    expect(html).toContain('class="state state--error" role="alert"');
    for (const code of [...ErrorCode.options, 'UNKNOWN'] as const) {
      expect(html).toContain(translate('en', ERROR_TEXT[code].message));
    }
    // One copy button per sample with a request ID (every code), plus the error state's.
    expect(count(html, translate('en', 'error.copyRequestId'))).toBe(ErrorCode.options.length + 1);
    // The server's unknown message key and the raw HTML body never show.
    expect(html).not.toContain('errors.sample');
    expect(html).not.toContain('Bad Gateway');
  });

  it('shows the data grid with the 100,000-cell sample, rendering only part of it', () => {
    expect(html).toContain(translate('en', 'design.section.grid'));
    expect(html).toContain(
      translate('en', 'design.grid.description', {
        rows: '10,000',
        columns: '10',
        cells: '100,000',
      }),
    );
    expect(html).toContain(
      `role="grid" aria-label="${translate('en', 'design.grid.label')}" aria-rowcount="10001" aria-colcount="11"`,
    );
    expect(count(html, 'role="gridcell"')).toBeLessThan(300);
  });

  it('gives the grid the row height of the chosen density', () => {
    expect(render('/design', { density: 'spacious' })).toMatch(
      /role="row" aria-rowindex="2" class="grid__row" style="[^"]*height:36px/,
    );
  });

  it('renders no raw message keys', () => {
    expect(leakedKeys(html)).toEqual([]);
    expect(leakedKeys(render('/design', { locale: 'ru' }))).toEqual([]);
  });
});
