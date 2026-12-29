import { DEFAULT_LOCALE, LOCALES, type Locale } from '../i18n/translate.js';

/**
 * The first of the browser's languages the app speaks (by language, ignoring the region), or
 * the default. Used until the visitor picks a language (see
 * preferences-storage.ts).
 */
export const browserLocale = (languages: readonly string[]): Locale => {
  for (const language of languages) {
    const primary = language.toLowerCase().split('-')[0] ?? '';
    const found = LOCALES.find((locale) => locale === primary);
    if (found !== undefined) return found;
  }
  return DEFAULT_LOCALE;
};
