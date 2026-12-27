import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { appClassName } from '../App.js';
import { I18nProvider } from '../i18n/I18nProvider.js';
import type { Locale } from '../i18n/translate.js';
import { DegradationBanner } from './DegradationBanner.js';

const render = (text: string | null, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <DegradationBanner text={text} />
    </I18nProvider>,
  );

describe('DegradationBanner', () => {
  it('shows nothing without a banner', () => {
    expect(render(null)).toBe('');
  });

  it('shows the text as a status message with a translated label', () => {
    expect(render('Saving is slow right now.')).toBe(
      '<div class="degradation-banner" role="status" aria-label="Service notice">Saving is slow right now.</div>',
    );
    expect(render('x', 'ru')).toContain('aria-label="Уведомление о работе сервиса"');
    expect(render('x', 'es')).toContain('aria-label="Aviso del servicio"');
  });

  it('shows markup as plain text', () => {
    const html = render('<img src=x onerror=alert(1)> <b>down</b>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &lt;b&gt;down&lt;/b&gt;');
  });
});

describe('appClassName', () => {
  it('adds a grid row for the banner, except on full pages', () => {
    expect(appClassName(false, false)).toBe('app');
    expect(appClassName(false, true)).toBe('app app--with-banner');
    expect(appClassName(true, true)).toBe('app app--page');
  });
});
