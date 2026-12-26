import { PublicLinkId, PublicLinkSummary, TableId } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { MESSAGES, translatorFor, type Locale } from '../i18n/translate.js';
import { apiError } from '../session/testing.js';
import { ShareLinksView, scopeTableOf, type ShareLinksViewProps } from './ShareDialog.js';
import type { ShareLinksState } from './share-links.js';

const en = translatorFor('en');

const summary = (overrides: Partial<Record<string, unknown>>) =>
  PublicLinkSummary.parse({
    id: 'pl_1',
    workbookId: 'wb_1',
    tableId: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    expiresAt: null,
    status: 'active',
    reports: 0,
    ...overrides,
  });

const WHOLE = summary({});
const TABLE = summary({
  id: 'pl_2',
  tableId: 't_1',
  expiresAt: '2027-01-01T10:00:00.000Z',
  status: 'expired',
  reports: 2,
});
const GONE = summary({ id: 'pl_3', tableId: 't_gone', status: 'disabled', reports: 5 });
const TABLES = [{ id: TableId.parse('t_1'), name: '<b>Prices</b>' }];
const URL_1 = 'https://app.example.com/view#AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const READY: ShareLinksState = {
  list: { status: 'ready', data: [WHOLE, TABLE, GONE] },
  busy: false,
  error: undefined,
  revealed: undefined,
};

const render = (props: Partial<ShareLinksViewProps> = {}, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <ShareLinksView
        state={READY}
        tables={TABLES}
        canEdit
        form={{ scope: '*', expiry: 'never' }}
        confirming={undefined}
        copy={undefined}
        onFormChange={vi.fn()}
        onCreate={vi.fn()}
        onRetry={vi.fn()}
        onAskRevoke={vi.fn()}
        onRevoke={vi.fn()}
        onCopy={vi.fn()}
        onHide={vi.fn()}
        onDismissError={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );

const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

describe('ShareLinksView', () => {
  it('offers admins the scope and expiry choices and the create button', () => {
    const html = render();
    expect(html).toContain(en('share.scope'));
    expect(html).toContain(`<option value="*" selected="">${en('share.scope.workbook')}</option>`);
    expect(html).toContain('<option value="t_1">');
    for (const key of [
      'share.expiry.never',
      'share.expiry.day',
      'share.expiry.week',
      'share.expiry.month',
      'share.expiry.year',
    ] as const) {
      expect(html).toContain(en(key));
    }
    expect(html).toContain(en('share.create'));
  });

  it('lists each link with its scope, dates, status in words and reports', () => {
    const html = render();
    expect(html).toContain(en('share.scope.workbook'));
    // Table names are user data: shown as text, never as markup.
    expect(html).toContain('&lt;b&gt;Prices&lt;/b&gt;');
    expect(html).not.toContain('<b>Prices</b>');
    expect(html).toContain(en('share.scope.deletedTable'));
    expect(html).toContain(en('share.noExpiry'));
    expect(html).toContain('share-dialog__status--expired');
    expect(html).toContain(en('share.status.expired'));
    expect(html).toContain(en('share.status.disabled'));
    expect(html).toContain(en('share.reports', { count: 5 }));
    expect(html.split(`>${en('share.revoke')}<`).length - 1).toBe(3);
  });

  it('shows a new link once with a copy button and the warning', () => {
    const html = render({
      state: { ...READY, revealed: { id: WHOLE.id, url: URL_1 } },
      copy: 'copied',
    });
    expect(html).toContain(`<code class="share-dialog__url">${URL_1}</code>`);
    expect(html).toContain(en('share.shownOnce'));
    expect(html).toContain(en('share.copy'));
    expect(html).toContain(en('share.copied'));
    expect(html).toContain(en('share.hide'));
  });

  it('asks before revoking', () => {
    const html = render({ confirming: PublicLinkId.parse('pl_2') });
    expect(html).toContain(en('share.confirm'));
    expect(html).toContain(en('share.confirmRevoke'));
    expect(html.split(`>${en('share.revoke')}<`).length - 1).toBe(2);
  });

  it('shows members and viewers the list only', () => {
    const html = render({ canEdit: false });
    expect(html).toContain(en('share.adminsOnly'));
    expect(html).not.toContain(en('share.create'));
    expect(html).not.toContain(`>${en('share.revoke')}<`);
    expect(html).toContain(en('share.status.active'));
  });

  it('has loading, empty and error states', () => {
    expect(render({ state: { ...READY, list: { status: 'loading' } } })).toContain(
      en('share.loading'),
    );
    expect(render({ state: { ...READY, list: { status: 'ready', data: [] } } })).toContain(
      en('share.empty'),
    );
    const failed = render({
      state: { ...READY, list: { status: 'error', error: { kind: 'network' } } },
    });
    expect(failed).toContain(en('states.retry'));
    const refused = render({
      state: { ...READY, error: apiError('CONFLICT', 'errors.publicLink.tooMany') },
    });
    expect(refused).toContain('role="alert"');
    expect(refused).toContain(en('errors.publicLink.tooMany'));
  });

  it('is translated', () => {
    for (const locale of ['ru', 'es'] as const) {
      const html = render(
        { state: { ...READY, revealed: { id: WHOLE.id, url: URL_1 } }, copy: 'failed' },
        locale,
      );
      expect(leakedKeys(html)).toEqual([]);
      expect(html).toContain(translatorFor(locale)('share.copyFailed'));
    }
  });
});

describe('scopeTableOf', () => {
  it('reads the whole workbook or a table', () => {
    expect(scopeTableOf('*')).toBeNull();
    expect(scopeTableOf('t_1')).toBe('t_1');
    expect(scopeTableOf('not a table')).toBeNull();
  });
});
