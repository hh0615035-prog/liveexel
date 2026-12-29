// The display preferences kept in this browser, in localStorage. Every page change is a full page
// load, so without this the language, density and fonts chosen in Settings would be lost on the
// next page. The app, public view pages and the site pages share them, so a language picked on
// one is used by the others. Only the option names of preferences.ts are stored, nothing personal.
import { LOCALES, type Locale } from './i18n/translate.js';
import { ANIMATION_SETTINGS } from './motion.js';
import {
  DATA_FONTS,
  DATA_FONT_SIZES,
  DEFAULT_PREFERENCES,
  DENSITIES,
  type Preferences,
} from './preferences.js';

/** localStorage, as far as this file uses it. */
export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PreferenceStore {
  /** The stored preferences; the browser's language and the defaults for anything not stored. */
  readonly load: () => Preferences;
  readonly save: (preferences: Preferences) => void;
  /** Stores a language picked on a page without settings, keeping the other preferences. */
  readonly saveLocale: (locale: Locale) => void;
}

export const PREFERENCES_KEY = 'livetables:preferences';

/** This browser's localStorage, or undefined where the browser blocks it. */
export const browserPreferenceStorage = (): PreferenceStorage | undefined => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};

/** What is stored, unchecked: an empty object for nothing, broken JSON or another shape. */
const storedFields = (
  storage: PreferenceStorage | undefined,
): Readonly<Partial<Record<keyof Preferences, unknown>>> => {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(PREFERENCES_KEY) ?? '{}');
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
};

/** The option equal to a stored value, or the fallback (e.g. for an option removed since). */
const optionOf = <T extends string | number>(
  options: readonly T[],
  value: unknown,
  fallback: T,
): T => options.find((option) => option === value) ?? fallback;

/**
 * The preference store over `storage`. Without storage (blocked, or full) the preferences last
 * until the page closes. `browserLanguage` is used until the visitor picks a language.
 */
export const createPreferenceStore = (
  storage: PreferenceStorage | undefined,
  browserLanguage: Locale,
): PreferenceStore => {
  const load = (): Preferences => {
    const stored = storedFields(storage);
    return {
      locale: optionOf(LOCALES, stored.locale, browserLanguage),
      density: optionOf(DENSITIES, stored.density, DEFAULT_PREFERENCES.density),
      dataFont: optionOf(DATA_FONTS, stored.dataFont, DEFAULT_PREFERENCES.dataFont),
      dataFontSize: optionOf(
        DATA_FONT_SIZES,
        stored.dataFontSize,
        DEFAULT_PREFERENCES.dataFontSize,
      ),
      animations: optionOf(ANIMATION_SETTINGS, stored.animations, DEFAULT_PREFERENCES.animations),
    };
  };
  const save = (preferences: Preferences): void => {
    try {
      storage?.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
    } catch {
      // Storage is full or blocked: the choice still applies until the page closes.
    }
  };
  return {
    load,
    save,
    saveLocale: (locale) => {
      save({ ...load(), locale });
    },
  };
};
