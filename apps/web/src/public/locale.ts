import { DEFAULT_LOCALE, LOCALES, type Locale } from '../i18n/translate.js';

/**
 * The first of the browser's languages the app speaks (by language, ignoring the region), or
 * the default. Public view visitors have no settings, so this picks their page's language.
 */
export const browserLocale = (languages: readonly string[]): Locale => {
  for (const language of languages) {
    const primary = language.toLowerCase().split('-')[0] ?? '';
    const found = LOCALES.find((locale) => locale === primary);
    if (found !== undefined) return found;
  }
  return DEFAULT_LOCALE;
};
