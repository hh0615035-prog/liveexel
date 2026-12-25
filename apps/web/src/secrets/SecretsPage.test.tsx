import { maxNameLength, maxSecretValueLength } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { MESSAGES, translatorFor, type Locale } from '../i18n/translate.js';
import { apiError } from '../session/testing.js';
import { TextField } from '../ui/Field.js';
import {
  SecretsView,
  secretNameProblem,
  secretValueProblem,
  type SecretsViewProps,
} from './SecretsPage.js';
import type { SecretListState } from './secret-list.js';
import { UNUSED, WEATHER } from './secrets-testing.js';

const en = translatorFor('en');

const state = (list: SecretListState['list'], extra: Partial<SecretListState> = {}) => ({
  list,
  busy: false,
  error: undefined,
  ...extra,
});

const render = (props: Partial<SecretsViewProps> = {}, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <SecretsView
        state={state({ status: 'ready', data: [WEATHER, UNUSED] })}
        canEdit
        onRetry={vi.fn()}
        onCreate={vi.fn()}
        onReplace={vi.fn()}
        onDelete={vi.fn()}
        onDismissError={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );

const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

const escaped = (text: string) => text.replace(/</g, '&lt;').replace(/>/g, '&gt;');

describe('SecretsView', () => {
  it('is the main landmark with a heading and says values are never shown again', () => {
    const html = render();
    expect(html).toMatch(/^<main class="secret-list" id="main" tabindex="-1">/);
    expect(html).toContain(`<h1 class="secret-list__title">${en('secrets.title')}</h1>`);
    expect(html).toContain(en('secrets.intro'));
  });

  it('lists each secret by name (as text), when it was added and last used', () => {
    const html = render();
    expect(html).toContain('<span class="secret-list__name">Weather API</span>');
    expect(html).toContain('<span class="secret-list__name">&lt;b&gt;Mail&lt;/b&gt;</span>');
    expect(html).toContain(en('secrets.neverUsed'));
    expect(html).toContain('2026');
    expect(html).not.toContain('sec_weather');
    expect(leakedKeys(html)).toEqual([]);
  });

  it('offers add, replace and delete to admins only', () => {
    const admin = render();
    expect(admin).toContain(en('secrets.create'));
    expect(admin).toContain(en('secrets.replace', { name: 'Weather API' }));
    expect(admin).toContain(escaped(en('secrets.delete', { name: '<b>Mail</b>' })));
    const member = render({ canEdit: false });
    expect(member).not.toContain(en('secrets.create'));
    expect(member).not.toContain(en('secrets.replace', { name: 'Weather API' }));
    expect(member).not.toContain(en('secrets.delete', { name: 'Weather API' }));
    expect(member).toContain(en('secrets.adminsOnly'));
  });

  it('shows the loading, empty and error states', () => {
    expect(render({ state: state({ status: 'loading' }) })).toContain(en('secrets.loading'));
    const empty = render({ state: state({ status: 'ready', data: [] }) });
    expect(empty).toContain(en('secrets.empty'));
    expect(empty).toContain(en('secrets.emptyHint'));
    const failed = render({ state: state({ status: 'error', error: { kind: 'network' } }) });
    expect(failed).toContain(en('error.network.message'));
  });

  it('shows why the last change failed, with the server message', () => {
    const html = render({
      state: state(
        { status: 'ready', data: [WEATHER] },
        { error: apiError('CONFLICT', 'errors.secret.nameTaken') },
      ),
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain(en('errors.secret.nameTaken'));
  });

  it.each(['ru', 'es'] as const)('is translated in %s', (locale) => {
    const html = render({}, locale);
    expect(html).toContain(translatorFor(locale)('secrets.title'));
    expect(leakedKeys(html)).toEqual([]);
  });
});

describe('secret form checks', () => {
  it('needs a name, at most maxNameLength characters', () => {
    expect(secretNameProblem('  ', en)).toBe(en('secrets.nameRequired'));
    expect(secretNameProblem('x'.repeat(maxNameLength + 1), en)).toBe(
      en('secrets.tooLong', { max: maxNameLength }),
    );
    expect(secretNameProblem(' Weather API ', en)).toBeUndefined();
  });

  it('needs a value, at most maxSecretValueLength characters', () => {
    expect(secretValueProblem('', en)).toBe(en('secrets.valueRequired'));
    expect(secretValueProblem('x'.repeat(maxSecretValueLength + 1), en)).toBe(
      en('secrets.tooLong', { max: maxSecretValueLength }),
    );
    expect(secretValueProblem('x', en)).toBeUndefined();
  });
});

describe('password field', () => {
  it('masks what is typed and keeps the browser from remembering it', () => {
    const html = renderToStaticMarkup(
      <TextField
        label="Value"
        type="password"
        autoComplete="new-password"
        value="typed"
        onChange={vi.fn()}
      />,
    );
    expect(html).toContain('type="password"');
    expect(html).toContain('autoComplete="new-password"');
  });
});
