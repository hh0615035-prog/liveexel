import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fakeDraftsApi } from '../drafts/drafts-testing.js';
import { fakeHistoryApi } from '../history/history-testing.js';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { translatorFor } from '../i18n/translate.js';
import { SessionProvider, type SessionSetup } from '../session/SessionProvider.js';
import { createSessionStore } from '../session/session-store.js';
import { CURRENT, fakeAuthApi } from '../session/testing.js';
import { WorkbookProvider } from '../workbook/WorkbookProvider.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity } from '../workbook/test-kit.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { TopBar } from './TopBar.js';

const t = translatorFor('en');

const render = (
  role: 'admin' | 'member' | 'viewer',
  {
    drafts = true,
    server = true,
    history = true,
  }: { drafts?: boolean; server?: boolean; history?: boolean } = {},
) => {
  const session: SessionSetup = {
    store: createSessionStore(fakeAuthApi().api, {
      status: 'signedIn',
      current: { ...CURRENT, role },
      pending: false,
    }),
    loginUrl: 'https://api.example.com/auth/login',
    devLogin: false,
    ...(drafts ? { drafts: fakeDraftsApi().api } : {}),
    ...(history ? { history: fakeHistoryApi().api } : {}),
  };
  return renderToStaticMarkup(
    <I18nProvider locale="en">
      <TooltipProvider>
        <SessionProvider setup={session}>
          <WorkbookProvider store={createWorkbookStore(sampleWorkbook, counterIdentity())}>
            <TopBar onOpenSettings={() => undefined} showWorkbookList={server} />
          </WorkbookProvider>
        </SessionProvider>
      </TooltipProvider>
    </I18nProvider>,
  );
};

describe('TopBar on a server workbook (P43)', () => {
  it("links admins to the workbook's draft review screen", () => {
    const html = render('admin');
    expect(html).toContain(
      `<a class="button top-bar__link" href="/workbooks/${sampleWorkbook.id}/drafts">${t('drafts.review.open')}</a>`,
    );
  });

  it('shows members no review link (their indicator appears once their drafts load)', () => {
    for (const role of ['member', 'viewer'] as const) {
      expect(render(role)).not.toContain(t('drafts.review.open'));
    }
  });

  it('shows nothing of drafts without the API or for a workbook kept on this device', () => {
    expect(render('admin', { drafts: false })).not.toContain(t('drafts.review.open'));
    expect(render('admin', { server: false })).not.toContain(t('drafts.review.open'));
  });
});

describe('TopBar history link (P44)', () => {
  it("links every member to the workbook's snapshots and history", () => {
    for (const role of ['admin', 'member', 'viewer'] as const) {
      expect(render(role)).toContain(
        `<a class="button top-bar__link" href="/workbooks/${sampleWorkbook.id}/history">${t('history.open')}</a>`,
      );
    }
  });

  it('shows no history link without the API or for a workbook kept on this device', () => {
    expect(render('admin', { history: false })).not.toContain(t('history.open'));
    expect(render('admin', { server: false })).not.toContain(t('history.open'));
  });
});
