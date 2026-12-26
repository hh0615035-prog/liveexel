import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { LOCALES, MESSAGES, translatorFor, type Locale } from '../i18n/translate.js';
import { apiError } from '../session/testing.js';
import { AcceptInvitationView, type AcceptInvitationViewProps } from './AcceptInvitationPage.js';

const en = translatorFor('en');

const render = (props: Partial<AcceptInvitationViewProps> = {}, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <AcceptInvitationView
        hasToken
        email="ivy@example.com"
        state={{ status: 'ready' }}
        onAccept={vi.fn()}
        onDecline={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );

const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

describe('AcceptInvitationView', () => {
  it('asks to accept, naming the signed-in address', () => {
    const html = render();
    expect(html).toMatch(/^<main class="invitation-page" id="main" tabindex="-1">/);
    expect(html).toContain(en('invitation.title'));
    expect(html).toContain(en('invitation.signedInAs', { email: 'ivy@example.com' }));
    expect(html).toContain(en('invitation.accept'));
    expect(html).toContain(en('invitation.decline'));
  });

  it('waits while accepting', () => {
    const html = render({ state: { status: 'accepting' } });
    expect(html).toContain(en('invitation.accepting'));
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });

  it('says why accepting failed, with what to do', () => {
    const html = render({
      state: { status: 'error', error: apiError('FORBIDDEN', 'errors.invitations.wrongAccount') },
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain(en('errors.invitations.wrongAccount'));
    expect(html).toContain(en('error.invitationWrongAccount.action'));
    // Accepting again stays possible (for example after another sign-in).
    expect(html).toContain(en('invitation.accept'));
  });

  it('explains an incomplete link and leads to the workbooks', () => {
    const html = render({ hasToken: false });
    expect(html).toContain(en('invitation.missing'));
    expect(html).toContain(en('invitation.toWorkbooks'));
    expect(html).not.toContain(en('invitation.accept'));
  });

  it.each(LOCALES)('is fully translated in %s', (locale) => {
    expect(leakedKeys(render({}, locale))).toEqual([]);
    expect(leakedKeys(render({ hasToken: false }, locale))).toEqual([]);
  });
});
