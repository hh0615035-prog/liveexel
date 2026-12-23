// Translation without a library: every user-visible string is a typed key looked up in the
// active locale's messages. A missing key is a type error, so no locale can lack a string.
import { en, type MessageKey, type Messages } from './messages/en.js';
import { es } from './messages/es.js';
import { ru } from './messages/ru.js';

export type { MessageKey, Messages } from './messages/en.js';

export const LOCALES = ['en', 'ru', 'es'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';

export const MESSAGES: Readonly<Record<Locale, Messages>> = { en, ru, es };

export const isLocale = (value: string): value is Locale =>
  (LOCALES as readonly string[]).includes(value);

/** Whether a string (from the server, say) is one of the app's message keys. */
export const isMessageKey = (value: string): value is MessageKey => Object.hasOwn(en, value);

/** Values for a message's {placeholders}. */
export type MessageParams = Readonly<Record<string, string | number>>;

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;

/** The placeholder names a message uses, sorted. */
export const placeholdersIn = (message: string): string[] =>
  [...new Set([...message.matchAll(PLACEHOLDER)].map((match) => match[1] ?? ''))].sort();

/**
 * The message for `key` in `locale`, with {placeholders} replaced by `params`. A placeholder
 * without a value stays as written, so the gap is visible instead of silently empty.
 */
export const translate = (locale: Locale, key: MessageKey, params: MessageParams = {}): string =>
  MESSAGES[locale][key].replace(PLACEHOLDER, (whole, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    return value === undefined ? whole : String(value);
  });

/** A translate function bound to one locale. */
export type Translate = (key: MessageKey, params?: MessageParams) => string;

export const translatorFor =
  (locale: Locale): Translate =>
  (key, params) =>
    translate(locale, key, params);
