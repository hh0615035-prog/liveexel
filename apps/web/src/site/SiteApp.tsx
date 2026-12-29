// The root of a site page (P49): the visitor's language (their choice, or the browser's),
// with the document's language, title and description following it. No session and no API
// calls: these pages are plain content.
import { useEffect, useState } from 'react';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { translate, type Locale } from '../i18n/translate.js';
import { DEFAULT_PREFERENCES, preferenceAttributes } from '../preferences.js';
import { sitePage, type SitePageId } from './pages.js';
import { SiteScreen } from './SiteScreen.js';

export interface SiteAppProps {
  readonly page: SitePageId;
  readonly initialLocale: Locale;
  /** Keeps a language picked here for the next page. */
  readonly saveLocale: (locale: Locale) => void;
}

export function SiteApp({ page, initialLocale, saveLocale }: SiteAppProps) {
  const [locale, setLocale] = useState<Locale>(initialLocale);

  useEffect(() => {
    const { titleKey, descriptionKey } = sitePage(page);
    document.documentElement.lang = locale;
    document.title = translate(locale, titleKey);
    document
      .querySelector('meta[name="description"]')
      ?.setAttribute('content', translate(locale, descriptionKey));
  }, [locale, page]);

  return (
    <I18nProvider locale={locale}>
      <div className="app app--page" {...preferenceAttributes(DEFAULT_PREFERENCES)}>
        <SiteScreen
          page={page}
          locale={locale}
          onLocaleChange={(next) => {
            setLocale(next);
            saveLocale(next);
          }}
        />
      </div>
    </I18nProvider>
  );
}
