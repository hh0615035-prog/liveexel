import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import { MESSAGES, translate, translatorFor, type Locale } from '../i18n/translate.js';
import { DEFAULT_PREFERENCES } from '../preferences.js';
import { mainMenuItems } from '../shell/TopBar.js';
import { LoginPage } from './LoginPage.js';
import type { SessionSetup } from './SessionProvider.js';
import { createSessionStore, type SessionState } from './session-store.js';
import { BLOCKED, CURRENT, fakeAuthApi } from './testing.js';

const LOGIN_URL = 'https://api.example.com/auth/login';

const setupWith = (state: SessionState, devLogin = true): SessionSetup => ({
  store: createSessionStore(fakeAuthApi().api, state),
  loginUrl: LOGIN_URL,
  devLogin,
});

const render = (
  state: SessionState,
  {
    path = '/',
    locale = 'en',
    devLogin = true,
  }: { path?: string; locale?: Locale; devLogin?: boolean } = {},
) =>
  renderToStaticMarkup(
    <App
      path={path}
      initialPreferences={{ ...DEFAULT_PREFERENCES, locale }}
      session={setupWith(state, devLogin)}
    />,
  );

/** Message keys never reach the page as text: every string is translated. */
const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

const signedOut: SessionState = { status: 'signedOut', pending: false };
const signedIn: SessionState = { status: 'signedIn', current: CURRENT, pending: false };
const t = translatorFor('en');

describe('the app without a session', () => {
  const html = render(signedOut);

  it('shows the login page instead of the app', () => {
    expect(html).toContain(`<h1 class="login__title"`);
    expect(html).toContain(t('login.title'));
    expect(html).not.toContain('class="top-bar"');
    expect(html).not.toContain('class="left-panel"');
    expect(html).toMatch(
      /<main class="session-screen login" id="main" tabindex="-1" aria-labelledby="[^"]+">/,
    );
  });

  it('starts single sign-on with a plain link to the API', () => {
    expect(html).toContain(
      `<a class="button button--primary login__sso" href="${LOGIN_URL}">${t('login.sso')}</a>`,
    );
    expect(html).toContain(t('login.twoFactor'));
  });

  it('offers the development login with labelled email and name fields', () => {
    expect(html).toMatch(/<form class="login__dev" aria-labelledby="[^"]+" noValidate="">/);
    expect(html).toContain(t('login.dev.warning'));
    expect(html).toMatch(
      /<label for="([^"]+)">Email address<\/label><input id="\1" type="email" autoComplete="email"/,
    );
    expect(html).toContain('type="text" autoComplete="name"');
    expect(html).toContain(`>${t('login.dev.displayName')}</label>`);
    expect(html).toContain(
      `<button type="submit" class="button">${t('login.dev.submit')}</button>`,
    );
  });

  it('leaves the development login out when it is not offered', () => {
    const production = render(signedOut, { devLogin: false });
    expect(production).not.toContain('login__dev');
    expect(production).not.toContain('type="email"');
    expect(production).toContain('login__sso');
  });

  it('waits for a sign-in with the button disabled', () => {
    expect(render({ status: 'signedOut', pending: true })).toContain(
      `<button type="submit" class="button" disabled="">${t('login.dev.signingIn')}</button>`,
    );
  });

  it('says why a sign-in was refused, with the request ID', () => {
    const refused = render({ ...signedOut, error: BLOCKED });
    expect(refused).toMatch(/<div class="login__error" role="alert"><div class="error-message">/);
    expect(refused).toContain(t('errors.auth.blocked'));
    expect(refused).toContain(BLOCKED.requestId);
  });

  it('applies to every page, the design page too', () => {
    const design = render(signedOut, { path: '/design' });
    expect(design).toContain('login__sso');
    expect(design).not.toContain('design__');
  });

  it('is translated', () => {
    const ru = render(signedOut, { locale: 'ru' });
    expect(ru).toContain(translate('ru', 'login.title'));
    expect(ru).toContain(translate('ru', 'login.sso'));
    expect(ru).not.toContain(t('login.sso'));
    expect(leakedKeys(html)).toEqual([]);
    expect(leakedKeys(ru)).toEqual([]);
  });
});

describe('the app while the session is checked', () => {
  it('shows a loading state, and neither the app nor the login page', () => {
    const html = render({ status: 'checking' });
    expect(html).toContain('role="status"');
    expect(html).toContain(t('session.checking'));
    expect(html).not.toContain('class="top-bar"');
    expect(html).not.toContain('login__sso');
  });

  it('shows the error with "Try again" when the API cannot answer', () => {
    const html = render({ status: 'unavailable', error: { kind: 'network' } });
    expect(html).toContain('role="alert"');
    expect(html).toContain(t('error.network.message'));
    expect(html).toContain(`>${t('states.retry')}</button>`);
    expect(html).not.toContain('class="top-bar"');
    expect(leakedKeys(html)).toEqual([]);
  });
});

describe('the app with a session', () => {
  const html = render(signedIn);

  it('shows the app, not the login page', () => {
    expect(html).toContain('<header class="top-bar"');
    expect(html).not.toContain('login__');
  });

  it('shows who is signed in, and their role in which workspace', () => {
    expect(html).toContain(
      `<p class="top-bar__account"><span class="top-bar__user">Ada Lovelace</span><span class="top-bar__role">Admin in Analytical Engines</span></p>`,
    );
    const ru = render(signedIn, { locale: 'ru' });
    expect(ru).toContain(
      translate('ru', 'account.roleInWorkspace', {
        role: translate('ru', 'role.admin'),
        workspace: 'Analytical Engines',
      }),
    );
  });

  it('shows user data as text, never as markup', () => {
    const tricky = render({
      ...signedIn,
      current: {
        ...CURRENT,
        user: { ...CURRENT.user, displayName: '<img src=x onerror=alert(1)>' },
        workspace: { ...CURRENT.workspace, name: '<b>{role}</b>' },
      },
    });
    expect(tricky).not.toContain('<img src=x');
    expect(tricky).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(tricky).toContain('&lt;b&gt;{role}&lt;/b&gt;');
  });

  it('offers no Share button for a workbook kept on this device', () => {
    const publicLinks = {
      list: vi.fn(),
      create: vi.fn(),
      revoke: vi.fn(),
    };
    const local = renderToStaticMarkup(
      <App
        path="/"
        initialPreferences={DEFAULT_PREFERENCES}
        session={{ ...setupWith(signedIn), publicLinks }}
      />,
    );
    expect(local).toContain('<header class="top-bar"');
    expect(local).not.toContain(`>${t('share.open')}</button>`);
    expect(publicLinks.list).not.toHaveBeenCalled();
  });

  it('reports a failed sign-out over the app, with a way to dismiss it', () => {
    const failed = render({ ...signedIn, error: { kind: 'network' } });
    expect(failed).toContain('<header class="top-bar"');
    expect(failed).toMatch(/<div class="session-alert" role="alert">/);
    expect(failed).toContain(t('error.network.message'));
    expect(failed).toContain(`>${t('session.dismiss')}</button>`);
    expect(html).not.toContain('session-alert');
  });
});

describe('the app without sign-in', () => {
  it('shows the app with no account and no login page', () => {
    const html = renderToStaticMarkup(<App path="/" />);
    expect(html).toContain('<header class="top-bar"');
    expect(html).not.toContain('top-bar__account');
    expect(html).not.toContain('login__');
  });
});

describe('main menu', () => {
  const actions = { onOpenSettings: vi.fn() };

  it('offers "Sign out" last, only when signed in', () => {
    const onSignOut = vi.fn();
    const items = mainMenuItems(t, { ...actions, onSignOut });
    expect(items.map((item) => item.id)).toEqual(['settings', 'design', 'sign-out']);
    const signOut = items.at(-1);
    expect(signOut?.label).toBe(t('menu.signOut'));
    if (signOut === undefined || !('onSelect' in signOut)) throw new Error('expected an action');
    signOut.onSelect();
    expect(onSignOut).toHaveBeenCalledOnce();
    expect(mainMenuItems(t, actions).map((item) => item.id)).toEqual(['settings', 'design']);
  });

  it('links to the workbook list, the secrets and the members first when working with a server', () => {
    const items = mainMenuItems(t, { ...actions, showWorkbookList: true });
    expect(items.map((item) => item.id)).toEqual([
      'all-workbooks',
      'secrets',
      'members',
      'settings',
      'design',
    ]);
    expect(items[0]).toEqual({ id: 'all-workbooks', label: t('menu.allWorkbooks'), href: '/' });
    expect(items[1]).toEqual({ id: 'secrets', label: t('menu.secrets'), href: '/secrets' });
    expect(items[2]).toEqual({ id: 'members', label: t('menu.members'), href: '/members' });
  });

  it('keeps "New workbook" first when there is one', () => {
    const onNewWorkbook = vi.fn();
    const items = mainMenuItems(t, { ...actions, onNewWorkbook, onSignOut: vi.fn() });
    expect(items.map((item) => item.id)).toEqual([
      'new-workbook',
      'settings',
      'design',
      'sign-out',
    ]);
  });
});

describe('LoginPage on its own', () => {
  it('renders without the app around it', () => {
    const html = renderToStaticMarkup(
      <LoginPage loginUrl={LOGIN_URL} devLogin={false} pending={false} onDevLogin={vi.fn()} />,
    );
    expect(html).toContain(t('login.intro'));
    expect(html).not.toContain('role="alert"');
  });
});
