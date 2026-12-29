import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { MESSAGES, translate } from './i18n/translate.js';
import { DEFAULT_PREFERENCES } from './preferences.js';
import { fakeDraftsApi } from './drafts/drafts-testing.js';
import { fakeHistoryApi } from './history/history-testing.js';
import { fakeMembersApi } from './members/members-testing.js';
import { fakeSecretsApi } from './secrets/secrets-testing.js';
import type { SessionSetup } from './session/SessionProvider.js';
import { createSessionStore, type SessionState } from './session/session-store.js';
import { CURRENT, fakeAuthApi } from './session/testing.js';
import { fakeWorkbooksApi } from './workbook/server-testing.js';
import { sampleWorkbook } from './workbook/sample-workbook.js';

const signedIn = (role: 'admin' | 'member' = 'admin'): SessionState => ({
  status: 'signedIn',
  current: { ...CURRENT, role },
  pending: false,
});

const setup = (state: SessionState): SessionSetup => ({
  store: createSessionStore(fakeAuthApi().api, state),
  loginUrl: 'https://api.example.com/auth/login',
  devLogin: false,
  workbooks: fakeWorkbooksApi().api,
  secrets: fakeSecretsApi().api,
  members: fakeMembersApi().api,
  drafts: fakeDraftsApi().api,
  history: fakeHistoryApi().api,
});

const render = (path: string, state: SessionState = signedIn(), token?: string) =>
  renderToStaticMarkup(
    <App
      path={path}
      initialPreferences={DEFAULT_PREFERENCES}
      workbook={sampleWorkbook}
      session={setup(state)}
      invitationToken={token}
    />,
  );

const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

const count = (html: string, part: string) => html.split(part).length - 1;

describe('App with a server', () => {
  it('shows the workbook list at "/", with the top bar but no workbook name', () => {
    const html = render('/');
    expect(count(html, '<header class="top-bar"')).toBe(1);
    expect(html).not.toContain('top-bar__workbook');
    expect(count(html, '<main ')).toBe(1);
    expect(html).toContain('<main class="workbook-list" id="main" tabindex="-1">');
    expect(html).toContain(translate('en', 'workbooks.loading'));
    expect(html).toContain(translate('en', 'workbooks.create'));
    expect(leakedKeys(html)).toEqual([]);
  });

  it('does not open the workbook given for working without a server', () => {
    expect(render('/')).not.toContain('Sample order');
  });

  it('offers creating workbooks to admins only', () => {
    expect(render('/', signedIn('member'))).not.toContain(translate('en', 'workbooks.create'));
  });

  it('opens a workbook from the server at its own path', () => {
    const html = render('/workbooks/wb-1');
    expect(html).toContain(translate('en', 'workbook.loading'));
    expect(html).not.toContain('workbook-list');
    expect(leakedKeys(html)).toEqual([]);
  });

  it('shows the list for a path that is not a workbook ID', () => {
    expect(render('/workbooks/not%20an%20id')).toContain('class="workbook-list"');
    expect(render('/elsewhere')).toContain('class="workbook-list"');
  });

  it('shows the secrets at "/secrets", with the top bar, loading', () => {
    const html = render('/secrets');
    expect(count(html, '<header class="top-bar"')).toBe(1);
    expect(count(html, '<main ')).toBe(1);
    expect(html).toContain('<main class="secret-list" id="main" tabindex="-1">');
    expect(html).toContain(translate('en', 'secrets.loading'));
    expect(html).toContain(translate('en', 'secrets.create'));
    expect(html).not.toContain('workbook-list');
    expect(leakedKeys(html)).toEqual([]);
  });

  it('offers adding secrets to admins only', () => {
    const html = render('/secrets', signedIn('member'));
    expect(html).not.toContain(translate('en', 'secrets.create'));
    expect(html).toContain(translate('en', 'secrets.adminsOnly'));
  });

  it("shows a workbook's draft review screen at its /drafts path, loading", () => {
    const html = render('/workbooks/wb-1/drafts');
    expect(count(html, '<header class="top-bar"')).toBe(1);
    expect(count(html, '<main ')).toBe(1);
    expect(html).toContain('<main class="member-list draft-review" id="main" tabindex="-1">');
    expect(html).toContain(translate('en', 'drafts.review.loading'));
    expect(html).toContain('href="/workbooks/wb-1"');
    expect(leakedKeys(html)).toEqual([]);
    expect(render('/workbooks/not%20an%20id/drafts')).toContain('class="workbook-list"');
  });

  it("shows a workbook's snapshots and history at its /history path, loading", () => {
    const html = render('/workbooks/wb-1/history', signedIn('member'));
    expect(count(html, '<header class="top-bar"')).toBe(1);
    expect(count(html, '<main ')).toBe(1);
    expect(html).toContain('<main class="member-list history-page" id="main" tabindex="-1">');
    expect(html).toContain(translate('en', 'history.changes.loading'));
    // A member may take snapshots; rolling back is for admins.
    expect(html).toContain(translate('en', 'history.snapshots.take'));
    expect(html).toContain(translate('en', 'history.intro'));
    expect(render('/workbooks/wb-1/history')).toContain(translate('en', 'history.introAdmin'));
    expect(leakedKeys(html)).toEqual([]);
    expect(render('/workbooks/not%20an%20id/history')).toContain('class="workbook-list"');
  });

  it('shows the members at "/members", with invitations and the invite button for admins', () => {
    const html = render('/members');
    expect(count(html, '<header class="top-bar"')).toBe(1);
    expect(count(html, '<main ')).toBe(1);
    expect(html).toContain('<main class="member-list" id="main" tabindex="-1">');
    expect(html).toContain(translate('en', 'members.loading'));
    expect(html).toContain(translate('en', 'invitations.loading'));
    expect(html).toContain(translate('en', 'invitations.invite'));
    expect(leakedKeys(html)).toEqual([]);
  });

  it('shows members and viewers the member list read-only, without invitations', () => {
    const html = render('/members', signedIn('member'));
    expect(html).toContain(translate('en', 'members.adminsOnly'));
    expect(html).not.toContain(translate('en', 'invitations.invite'));
    expect(html).not.toContain(translate('en', 'invitations.title'));
  });

  it("shows an invitation link's page with the account it will join with", () => {
    const html = render('/invitation', signedIn(), 'a'.repeat(43));
    expect(html).toContain('<main class="invitation-page" id="main" tabindex="-1">');
    expect(html).toContain(translate('en', 'invitation.accept'));
    expect(html).toContain(CURRENT.user.email);
    expect(html).not.toContain('a'.repeat(43));
    expect(leakedKeys(html)).toEqual([]);
    expect(render('/invitation')).toContain(translate('en', 'invitation.missing'));
  });

  it.each(['/', '/secrets', '/members', '/workbooks/wb-1/drafts', '/workbooks/wb-1/history'])(
    'lets keyboard users skip the top bar on %s',
    (path) => {
      const html = render(path);
      expect(
        count(html, `<a class="skip-link" href="#main">${translate('en', 'app.skipToMain')}</a>`),
      ).toBe(1);
      expect(html.indexOf('class="skip-link"')).toBeLessThan(
        html.indexOf('<header class="top-bar"'),
      );
      expect(count(html, 'id="main"')).toBe(1);
    },
  );

  it('keeps the design page', () => {
    expect(render('/design')).toMatch(/^<div class="app app--page"/);
  });

  it('shows the login page instead without a session', () => {
    const html = render('/', { status: 'signedOut', pending: false });
    expect(html).not.toContain('workbook-list');
    expect(html).toContain('login__');
  });
});
