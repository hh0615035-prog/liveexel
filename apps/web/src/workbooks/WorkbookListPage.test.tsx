import { WorkbookSummary } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { MESSAGES, translatorFor, type Locale } from '../i18n/translate.js';
import { WorkbookListView, type WorkbookListViewProps } from './WorkbookListPage.js';
import type { WorkbookListState } from './workbook-list.js';

const en = translatorFor('en');

const Q1 = WorkbookSummary.parse({
  id: 'wb-1',
  name: '<b>Q1</b>',
  revision: 2,
  updatedAt: '2026-12-23T10:00:00Z',
});

const state = (list: WorkbookListState['list'], extra: Partial<WorkbookListState> = {}) => ({
  list,
  busy: false,
  error: undefined,
  ...extra,
});

const render = (props: Partial<WorkbookListViewProps> = {}, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <WorkbookListView
        state={state({ status: 'ready', data: [Q1] })}
        workspaceName="Analytical Engines"
        canEdit
        onRetry={vi.fn()}
        onCreate={vi.fn()}
        onDelete={vi.fn()}
        onDismissError={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );

const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

describe('WorkbookListView', () => {
  it('is the main landmark with a heading and the workspace', () => {
    const html = render();
    expect(html).toMatch(/^<main class="workbook-list" id="main" tabindex="-1">/);
    expect(html).toContain(`<h1 class="workbook-list__title">${en('workbooks.title')}</h1>`);
    expect(html).toContain(en('workbooks.list', { workspace: 'Analytical Engines' }));
  });

  it('links each workbook to its page, names shown as text, with when it changed', () => {
    const html = render();
    expect(html).toContain(
      '<a class="workbook-list__open" href="/workbooks/wb-1">&lt;b&gt;Q1&lt;/b&gt;</a>',
    );
    expect(html).toContain('2026');
    expect(html).toContain(
      en('workbooks.delete', { name: '<b>Q1</b>' }).replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    );
    expect(leakedKeys(html)).toEqual([]);
  });

  it('offers create and delete to admins only', () => {
    const admin = render();
    expect(admin).toContain(en('workbooks.create'));
    const member = render({ canEdit: false });
    expect(member).not.toContain(en('workbooks.create'));
    expect(member).not.toContain('Delete');
  });

  it('shows the loading, empty and error states', () => {
    expect(render({ state: state({ status: 'loading' }) })).toContain(en('workbooks.loading'));
    const empty = render({ state: state({ status: 'ready', data: [] }) });
    expect(empty).toContain(en('workbooks.empty'));
    expect(empty).toContain(en('workbooks.emptyHint'));
    expect(render({ state: state({ status: 'ready', data: [] }), canEdit: false })).not.toContain(
      en('workbooks.emptyHint'),
    );
    const failed = render({ state: state({ status: 'error', error: { kind: 'network' } }) });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain(en('states.retry'));
  });

  it('disables the buttons while a change is on its way, and shows why one failed', () => {
    const html = render({
      state: state({ status: 'ready', data: [Q1] }, { busy: true, error: { kind: 'network' } }),
    });
    expect(html).toContain('disabled=""');
    expect(html).toContain('<div class="workbook-list__error" role="alert">');
    expect(html).toContain(en('session.dismiss'));
  });

  it('is translated in every language', () => {
    for (const locale of ['ru', 'es'] as const) {
      const html = render({}, locale);
      expect(html).toContain(translatorFor(locale)('workbooks.title'));
      expect(leakedKeys(html)).toEqual([]);
    }
  });
});
