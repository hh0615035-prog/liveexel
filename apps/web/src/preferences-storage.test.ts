import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES, type Preferences } from './preferences.js';
import {
  PREFERENCES_KEY,
  createPreferenceStore,
  type PreferenceStorage,
} from './preferences-storage.js';

const memoryStorage = (initial?: string): PreferenceStorage & { readonly text: () => unknown } => {
  const items = new Map<string, string>(
    initial === undefined ? [] : [[PREFERENCES_KEY, initial] as const],
  );
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
    text: () => items.get(PREFERENCES_KEY),
  };
};

const CHOSEN: Preferences = {
  locale: 'es',
  density: 'compact',
  dataFont: 'sans',
  dataFontSize: 16,
  animations: 'off',
};

describe('the preference store', () => {
  it('starts with the defaults in the browser’s language', () => {
    expect(createPreferenceStore(memoryStorage(), 'ru').load()).toEqual({
      ...DEFAULT_PREFERENCES,
      locale: 'ru',
    });
  });

  it('gives the saved preferences to the next page, whatever the browser’s language', () => {
    const storage = memoryStorage();
    createPreferenceStore(storage, 'en').save(CHOSEN);
    expect(createPreferenceStore(storage, 'ru').load()).toEqual(CHOSEN);
  });

  it('changes only the language for a page without settings', () => {
    const storage = memoryStorage();
    const store = createPreferenceStore(storage, 'en');
    store.save(CHOSEN);
    store.saveLocale('ru');
    expect(store.load()).toEqual({ ...CHOSEN, locale: 'ru' });
  });

  it.each([
    ['broken JSON', '{"locale":'],
    ['another type', '42'],
    ['null', 'null'],
    ['unknown options', '{"locale":"xx","density":"huge","dataFont":1,"dataFontSize":"13"}'],
  ])('falls back to the defaults for %s', (_name, text) => {
    expect(createPreferenceStore(memoryStorage(text), 'en').load()).toEqual(DEFAULT_PREFERENCES);
  });

  it('keeps the valid fields next to an unknown one', () => {
    const storage = memoryStorage('{"locale":"es","density":"huge"}');
    expect(createPreferenceStore(storage, 'en').load()).toEqual({
      ...DEFAULT_PREFERENCES,
      locale: 'es',
    });
  });

  it('stores the option names only', () => {
    const storage = memoryStorage();
    createPreferenceStore(storage, 'en').save(CHOSEN);
    expect(JSON.parse(String(storage.text()))).toEqual(CHOSEN);
  });

  it('works without storage, and when storage refuses', () => {
    const refusing: PreferenceStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('full');
      },
    };
    for (const storage of [undefined, refusing]) {
      const store = createPreferenceStore(storage, 'es');
      expect(() => {
        store.save(CHOSEN);
      }).not.toThrow();
      expect(store.load()).toEqual({ ...DEFAULT_PREFERENCES, locale: 'es' });
    }
  });
});
