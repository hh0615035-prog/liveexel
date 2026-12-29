import { BranchId, Cell, CellHistoryEntry, WorkbookId, type Role } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { LOCALES, MESSAGES, translatorFor, type Locale } from '../i18n/translate.js';
import { apiError } from '../session/testing.js';
import { CellHistoryList, recordsPastValues } from './CellHistoryDialog.js';
import { HistoryView, revisionSummaryParts, type HistoryViewProps } from './HistoryPage.js';
import { BEFORE_SNAPSHOT, revisionOf } from './history-testing.js';
import type { WorkbookHistoryState } from './workbook-history.js';

const en = translatorFor('en');

const READY: WorkbookHistoryState = {
  snapshots: { status: 'ready', data: [BEFORE_SNAPSHOT] },
  changes: {
    status: 'ready',
    data: {
      revisions: [
        revisionOf(3, {
          rollback: { revision: 1, snapshotId: BEFORE_SNAPSHOT.id, snapshotName: 'Before' },
          kinds: [{ kind: 'setCellValue', count: 2 }],
        }),
        revisionOf(2, {
          branchId: BranchId.parse('br_1'),
          branchName: '<i>Price fixes</i>',
          kinds: [
            { kind: 'setCellValue', count: 1 },
            { kind: 'renameTable', count: 1 },
          ],
        }),
        revisionOf(1, { authorName: null }),
      ],
      nextBefore: 1,
    },
  },
  loadingMore: false,
  snapshotName: '',
  confirming: undefined,
  busy: false,
  error: undefined,
  notice: undefined,
};

const render = (
  state: WorkbookHistoryState,
  role: Role = 'admin',
  props: Partial<HistoryViewProps> = {},
  locale: Locale = 'en',
) =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <HistoryView
        workbookId={WorkbookId.parse('wb_1')}
        role={role}
        state={state}
        onRetry={vi.fn()}
        onLoadMore={vi.fn()}
        onSnapshotNameChange={vi.fn()}
        onTakeSnapshot={vi.fn()}
        onConfirmRollback={vi.fn()}
        onRollback={vi.fn()}
        onDismissError={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );

const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

const count = (html: string, text: string) => html.split(text).length - 1;

describe('HistoryView', () => {
  it('is the main landmark with a heading and a way back to the workbook', () => {
    const html = render(READY);
    expect(html).toContain('<main class="member-list history-page" id="main" tabindex="-1">');
    expect(html).toContain(`<h1 class="member-list__title">${en('history.title')}</h1>`);
    expect(html).toContain('href="/workbooks/wb_1"');
  });

  it('lists each revision with its author, draft, time and summary, names escaped', () => {
    const html = render(READY);
    expect(html).toContain(en('history.revision', { revision: 3 }));
    expect(html).toContain(en('history.by', { author: 'Ann' }));
    expect(html).toContain(en('history.by', { author: en('history.unknownAuthor') }));
    expect(html).toContain('&lt;i&gt;Price fixes&lt;/i&gt;');
    expect(html).not.toContain('<i>Price fixes</i>');
    expect(html).toContain('&lt;b&gt;Before prices&lt;/b&gt;');
    expect(html).toContain(
      en('history.changes.rolledBackToSnapshot', { name: 'Before', revision: 1 }),
    );
    expect(html).toContain(en('history.kind.renameTable', { count: 1 }));
    expect(html).toContain(en('history.changes.more'));
  });

  it('offers rollbacks to admins only, never to the newest revision', () => {
    const admin = render(READY, 'admin');
    expect(count(admin, en('history.changes.rollBackHere'))).toBe(2);
    expect(count(admin, en('history.snapshots.restore'))).toBe(1);
    expect(admin).toContain(en('history.introAdmin'));
    for (const role of ['member', 'viewer'] as const) {
      const html = render(READY, role);
      expect(html).not.toContain(en('history.changes.rollBackHere'));
      expect(html).not.toContain(en('history.snapshots.restore'));
    }
    const busy = render({ ...READY, busy: true });
    expect(busy).not.toContain(en('history.changes.rollBackHere'));
  });

  it('lets admins and members take snapshots, not viewers', () => {
    expect(render(READY, 'member')).toContain(en('history.snapshots.take'));
    expect(render(READY, 'admin')).toContain(en('history.snapshots.take'));
    expect(render(READY, 'viewer')).not.toContain(en('history.snapshots.take'));
    // Without a name the button waits.
    expect(render(READY, 'member')).toMatch(/<button type="submit"[^>]*disabled=""/);
    expect(render({ ...READY, snapshotName: 'x'.repeat(201) }, 'member')).toContain(
      en('history.snapshots.nameTooLong', { max: 200 }),
    );
  });

  it('shows loading, empty, error and what was done', () => {
    const loading = render({
      ...READY,
      snapshots: { status: 'loading' },
      changes: { status: 'loading' },
    });
    expect(loading).toContain(en('history.snapshots.loading'));
    expect(loading).toContain(en('history.changes.loading'));
    const empty = render({
      ...READY,
      snapshots: { status: 'ready', data: [] },
      changes: { status: 'ready', data: { revisions: [], nextBefore: null } },
    });
    expect(empty).toContain(en('history.snapshots.empty'));
    expect(empty).toContain(en('history.changes.empty'));
    const failed = render({ ...READY, error: apiError('CONFLICT', 'errors.snapshot.nameTaken') });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain(en('errors.snapshot.nameTaken'));
    const done = render({ ...READY, notice: { kind: 'rolledBack', revision: 4, restored: 1 } });
    expect(done).toContain(en('history.rollback.done', { revision: 4, restored: 1 }));
  });

  it.each(LOCALES)('leaves no message key untranslated in %s', (locale) => {
    expect(leakedKeys(render(READY, 'admin', {}, locale))).toEqual([]);
  });
});

describe('revisionSummaryParts', () => {
  it('words a rollback first, then each kind with its count', () => {
    expect(
      revisionSummaryParts(
        revisionOf(5, {
          rollback: { revision: 2, snapshotId: null, snapshotName: null },
          kinds: [
            { kind: 'setCellValue', count: 3 },
            { kind: 'addRow', count: 1 },
          ],
        }),
        en,
      ),
    ).toEqual([
      en('history.changes.rolledBackTo', { revision: 2 }),
      en('history.kind.setCellValue', { count: 3 }),
      en('history.kind.addRow', { count: 1 }),
    ]);
  });
});

describe('recordsPastValues', () => {
  const schema = { schemaVersion: 1, nodes: [], edges: [] };
  const settings = (historyEnabled: boolean) => ({
    paused: false,
    triggerOnDependencyChange: true,
    webhookTrigger: false,
    historyEnabled,
  });
  const cell = { id: 'c1', rowId: 'r1', columnId: 'k1', value: { type: 'empty' as const } };

  it('is true only for a live cell with history on', () => {
    expect(recordsPastValues(undefined)).toBe(false);
    expect(recordsPastValues(Cell.parse(cell))).toBe(false);
    expect(recordsPastValues(Cell.parse({ ...cell, schema }))).toBe(false);
    expect(recordsPastValues(Cell.parse({ ...cell, schema, settings: settings(false) }))).toBe(
      false,
    );
    expect(recordsPastValues(Cell.parse({ ...cell, schema, settings: settings(true) }))).toBe(true);
  });
});

describe('CellHistoryList', () => {
  const renderList = (state: Parameters<typeof CellHistoryList>[0]['state']) =>
    renderToStaticMarkup(
      <I18nProvider locale="en">
        <CellHistoryList show={(value) => `shown ${value.type}`} state={state} onRetry={vi.fn()} />
      </I18nProvider>,
    );

  it('lists each value as its cell shows it, with when it was recorded', () => {
    const entries = [
      CellHistoryEntry.parse({
        value: { type: 'datetime', value: '2026-12-26T09:59:00Z' },
        recordedAt: '2026-12-26T10:00:00Z',
      }),
      CellHistoryEntry.parse({ value: { type: 'empty' }, recordedAt: '2026-12-25T10:00:00Z' }),
    ];
    const html = renderList({ status: 'ready', data: entries });
    expect(html).toContain(`<th scope="col">${en('cellHistory.value')}</th>`);
    expect(count(html, '<tr>')).toBe(3);
    expect(html).toContain('<td>shown datetime</td>');
    expect(html).not.toContain('2026-12-26T');
    expect(html).toContain(`<td>${en('review.value.empty')}</td>`);
  });

  it('shows loading, empty and errors', () => {
    expect(renderList({ status: 'loading' })).toContain(en('cellHistory.loading'));
    expect(renderList({ status: 'ready', data: [] })).toContain(en('cellHistory.empty'));
    expect(
      renderList({ status: 'error', error: apiError('FORBIDDEN', 'errors.auth.forbidden') }),
    ).toContain('role="alert"');
  });
});
