import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { DEFAULT_LOCALE, translatorFor, type Locale, type Translate } from './translate.js';

interface I18nValue {
  readonly locale: Locale;
  readonly t: Translate;
}

const I18nContext = createContext<I18nValue>({
  locale: DEFAULT_LOCALE,
  t: translatorFor(DEFAULT_LOCALE),
});

export function I18nProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  const value = useMemo(() => ({ locale, t: translatorFor(locale) }), [locale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** The active locale and its translate function. */
export const useI18n = (): I18nValue => useContext(I18nContext);
