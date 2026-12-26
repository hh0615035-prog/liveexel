import { UserId } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { LOCALES, MESSAGES, translatorFor, type Locale } from '../i18n/translate.js';
import { apiError } from '../session/testing.js';
import { MembersView, invitationEmailProblem, type MembersViewProps } from './MembersPage.js';
import type { MemberListState } from './member-list.js';
import { ADA, IVY_INVITATION, MIA, OLD_INVITATION, VIC } from './members-testing.js';

const en = translatorFor('en');

const READY: MemberListState = {
  members: { status: 'ready', data: [ADA, MIA, VIC] },
  invitations: { status: 'ready', data: [IVY_INVITATION, OLD_INVITATION] },
  busy: false,
  error: undefined,
};

const render = (props: Partial<MembersViewProps> = {}, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <MembersView
        state={READY}
        canEdit
        currentUserId={UserId.parse('u_ada')}
        onRetry={vi.fn()}
        onInvite={vi.fn()}
        onChangeRole={vi.fn()}
        onSetBlocked={vi.fn()}
        onRevoke={vi.fn()}
        onDismissError={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );

const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

describe('MembersView', () => {
  it('is the main landmark with a heading', () => {
    const html = render();
    expect(html).toMatch(/^<main class="member-list" id="main" tabindex="-1">/);
    expect(html).toContain(`<h1 class="member-list__title">${en('members.title')}</h1>`);
  });

  it('lists each member with role and status in words, names as text', () => {
    const html = render();
    expect(html).toContain('Ada Lovelace');
    expect(html).toContain(en('members.you'));
    expect(html).toContain('&lt;b&gt;Vic&lt;/b&gt;');
    expect(html).not.toContain('<b>Vic</b>');
    for (const key of ['role.admin', 'role.member', 'role.viewer'] as const) {
      expect(html).toContain(en(key));
    }
    expect(html).toContain(en('members.status.active'));
    // Blocked is said in words, not by color alone.
    expect(html).toContain(
      `<span class="member-list__status member-list__status--blocked">${en('members.status.blocked')}</span>`,
    );
  });

  it('gives admins every action, but never blocking themselves', () => {
    const html = render();
    expect(html).toContain(en('invitations.invite'));
    expect(html).toContain(en('members.changeRole', { name: 'Ada Lovelace' }));
    expect(html).not.toContain(en('members.block', { name: 'Ada Lovelace' }));
    expect(html).toContain(en('members.block', { name: 'Mia' }));
    expect(html).toContain(en('members.unblock', { name: '&lt;b&gt;Vic&lt;/b&gt;' }));
    expect(html).toContain(en('invitations.revoke', { email: 'ivy@example.com' }));
  });

  it('shows members and viewers the list read-only, without invitations', () => {
    const html = render({
      canEdit: false,
      state: { ...READY, invitations: { status: 'hidden' } },
      currentUserId: UserId.parse('u_mia'),
    });
    expect(html).toContain(en('members.adminsOnly'));
    expect(html).toContain('Mia');
    expect(html).not.toContain('<button');
    expect(html).not.toContain(en('invitations.title'));
    expect(html).not.toContain('ivy@example.com');
  });

  it('lists open invitations with their link and email status', () => {
    const html = render();
    expect(html).toContain('ivy@example.com');
    expect(html).toContain(en('invitations.email.sent'));
    expect(html).toContain(en('invitations.email.failed'));
    expect(html).toContain('2026');
    const [expired = ''] = en('invitations.status.expired', { date: '|' }).split('|');
    const [pending = ''] = en('invitations.status.pending', { date: '|' }).split('|');
    expect(html).toContain(`--blocked">${expired}`);
    expect(html).toContain(`member-list__status">${pending}`);
  });

  it('shows the loading, empty and error states of each list', () => {
    const loading = render({
      state: { ...READY, members: { status: 'loading' }, invitations: { status: 'loading' } },
    });
    expect(loading).toContain(en('members.loading'));
    expect(loading).toContain(en('invitations.loading'));
    const empty = render({
      state: {
        ...READY,
        members: { status: 'ready', data: [] },
        invitations: { status: 'ready', data: [] },
      },
    });
    expect(empty).toContain(en('members.empty'));
    expect(empty).toContain(en('invitations.empty'));
    expect(empty).toContain(en('invitations.emptyHint'));
    const failed = render({
      state: {
        ...READY,
        members: { status: 'error', error: { kind: 'network' } },
        invitations: { status: 'error', error: { kind: 'network' } },
      },
    });
    expect(failed.split('role="alert"')).toHaveLength(3);
    expect(failed).toContain(en('states.retry'));
  });

  it('shows why a change failed, with a way to dismiss it', () => {
    const html = render({
      state: { ...READY, error: apiError('CONFLICT', 'errors.members.lastAdmin') },
    });
    expect(html).toContain(en('errors.members.lastAdmin'));
    expect(html).toContain(en('session.dismiss'));
  });

  it.each(LOCALES)('is fully translated in %s', (locale) => {
    expect(leakedKeys(render({}, locale))).toEqual([]);
  });
});

describe('invitationEmailProblem', () => {
  it.each([
    ['', en('invitations.emailRequired')],
    ['   ', en('invitations.emailRequired')],
    ['ivy', en('invitations.emailInvalid')],
    ['ivy@', en('invitations.emailInvalid')],
    ['ivy@example.com', undefined],
    [' ivy@example.com ', undefined],
  ])('%j → %s', (email, problem) => {
    expect(invitationEmailProblem(email, en)).toBe(problem);
  });
});
