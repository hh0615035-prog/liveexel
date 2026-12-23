import { ErrorCode } from '@livetables/contracts';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ERROR_TEXT } from '../errors/describe-error.js';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { translate, type Locale } from '../i18n/translate.js';
import { ErrorMessage } from './ErrorMessage.js';
import { EmptyState, ErrorState, LoadingState, StateView, type ScreenState } from './states.js';

const render = (node: ReactNode, locale: Locale = 'en') =>
  renderToStaticMarkup(<I18nProvider locale={locale}>{node}</I18nProvider>);

/** HTML-escaped as React renders text. */
const escaped = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const apiError = (code: string, extra: Record<string, unknown> = {}) => ({
  code,
  message: 'errors.something.happened',
  requestId: 'req_123',
  ...extra,
});

describe('LoadingState', () => {
  it('announces loading politely, with visible text', () => {
    expect(render(<LoadingState />)).toBe(
      '<div class="state state--loading" role="status"><span class="state__spinner" aria-hidden="true"></span><span>Loading…</span></div>',
    );
    expect(render(<LoadingState message="leftPanel.tabs.tables" />, 'es')).toContain(
      `<span>${translate('es', 'leftPanel.tabs.tables')}</span>`,
    );
  });
});

describe('EmptyState', () => {
  it('says what is missing', () => {
    expect(render(<EmptyState message="leftPanel.tables.empty" />)).toBe(
      '<div class="state state--empty"><p class="state__title">No tables yet.</p></div>',
    );
  });

  it('adds a description and actions when given', () => {
    const html = render(
      <EmptyState message="design.states.emptyTitle" description="design.states.emptyBody">
        <button type="button">x</button>
      </EmptyState>,
      'ru',
    );
    expect(html).toContain(translate('ru', 'design.states.emptyTitle'));
    expect(html).toContain(
      `<p class="state__description">${translate('ru', 'design.states.emptyBody')}</p>`,
    );
    expect(html).toContain('<button type="button">x</button>');
  });
});

describe('ErrorMessage', () => {
  it.each(ErrorCode.options)('shows %s as a message and what to do', (code) => {
    for (const locale of ['en', 'ru', 'es'] as const) {
      const html = render(<ErrorMessage error={apiError(code)} />, locale);
      expect(html).toContain(escaped(translate(locale, ERROR_TEXT[code].message)));
      expect(html).toContain(escaped(translate(locale, ERROR_TEXT[code].action)));
    }
  });

  it('shows the request ID with a button that copies it', () => {
    const html = render(<ErrorMessage error={{ error: apiError('INTERNAL') }} />);
    expect(html).toContain('Request ID <code class="error-message__id">req_123</code>');
    expect(html).toContain('<button type="button" class="button">Copy request ID</button>');
    // The copy result is announced in a live region, empty until a copy is tried.
    expect(html).toContain('<span class="error-message__copy-status" role="status"></span>');
  });

  it('never shows the raw error', () => {
    const raw = apiError('VALIDATION', {
      message: 'errors.validation.badField',
      details: { field: '<script>alert(1)</script>', nested: { token: 'sk_live_raw' } },
    });
    const html = render(<ErrorMessage error={raw} />);
    for (const part of [
      'errors.validation.badField',
      'script',
      'sk_live_raw',
      'field',
      '{',
      '"code"',
    ]) {
      expect(html).not.toContain(part);
    }
  });

  it('shows anything that is not an envelope as a generic message without a request ID', () => {
    const html = render(
      <ErrorMessage error={'{"error":{"code":"INTERNAL","requestId":"leak"}}'} />,
    );
    expect(html).toContain(translate('en', 'error.unknown.message'));
    expect(html).toContain(translate('en', 'error.unknown.action'));
    expect(html).not.toContain('leak');
    expect(html).not.toContain(translate('en', 'error.copyRequestId'));
  });
});

describe('ErrorState', () => {
  it('alerts with the error, and offers a retry only when it can', () => {
    const withRetry = render(
      <ErrorState error={apiError('RATE_LIMITED')} onRetry={() => undefined} />,
    );
    expect(withRetry).toMatch(
      /^<div class="state state--error" role="alert"><div class="error-message">/,
    );
    expect(withRetry).toContain(translate('en', 'error.rateLimited.message'));
    expect(withRetry).toContain('>Try again</button></div>');
    expect(render(<ErrorState error={apiError('RATE_LIMITED')} />)).not.toContain('Try again');
  });
});

describe('StateView', () => {
  const view = (state: ScreenState<readonly string[]>) =>
    render(
      <StateView
        state={state}
        isEmpty={(items) => items.length === 0}
        empty={{ message: 'leftPanel.tables.empty' }}
        onRetry={() => undefined}
      >
        {(items) => (
          <ul>
            {items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
      </StateView>,
    );

  it('shows loading, then the error, the empty state or the content', () => {
    expect(view({ status: 'loading' })).toBe(render(<LoadingState />));
    expect(view({ status: 'error', error: apiError('NOT_FOUND') })).toBe(
      render(<ErrorState error={apiError('NOT_FOUND')} onRetry={() => undefined} />),
    );
    expect(view({ status: 'ready', data: [] })).toBe(
      render(<EmptyState message="leftPanel.tables.empty" />),
    );
    expect(view({ status: 'ready', data: ['a', 'b'] })).toBe('<ul><li>a</li><li>b</li></ul>');
  });
});
