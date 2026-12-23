import { describe, expect, it } from 'vitest';
import {
  LOCALES,
  MESSAGES,
  isLocale,
  placeholdersIn,
  translate,
  translatorFor,
  type MessageKey,
} from './translate.js';

const keysOf = (locale: (typeof LOCALES)[number]) => Object.keys(MESSAGES[locale]).sort();

describe('messages', () => {
  it('has English, Russian and Spanish', () => {
    expect(LOCALES).toEqual(['en', 'ru', 'es']);
  });

  it.each(LOCALES)('%s has exactly the English keys', (locale) => {
    expect(keysOf(locale)).toEqual(keysOf('en'));
  });

  it.each(LOCALES)('%s has no empty message', (locale) => {
    const empty = Object.entries(MESSAGES[locale]).filter(([, text]) => text.trim() === '');
    expect(empty).toEqual([]);
  });

  it.each(LOCALES)('%s uses the same placeholders as English', (locale) => {
    const differing = Object.entries(MESSAGES.en).filter(
      ([key, text]) =>
        placeholdersIn(MESSAGES[locale][key as MessageKey]).join() !== placeholdersIn(text).join(),
    );
    expect(differing).toEqual([]);
  });

  it('translates the Russian and Spanish UI (not a copy of English)', () => {
    const same = (locale: 'ru' | 'es') =>
      Object.entries(MESSAGES.en).filter(
        ([key, text]) => MESSAGES[locale][key as MessageKey] === text,
      ).length;
    // Only names and technical strings may read the same (brand, language names, "{size} px",
    // "JSON"), and words spelt alike in Spanish ("Error", "Terminal").
    expect(same('ru')).toBeLessThan(10);
    expect(same('es')).toBeLessThan(14);
  });
});

describe('translate', () => {
  it('looks a key up in the locale', () => {
    expect(translate('en', 'settings.title')).toBe('Settings');
    expect(translate('ru', 'settings.title')).toBe(MESSAGES.ru['settings.title']);
    expect(translate('es', 'settings.title')).toBe('Ajustes');
  });

  it('fills placeholders, and leaves unknown or missing ones visible', () => {
    expect(translate('en', 'dataFont.size', { size: 13 })).toBe('13 px');
    expect(translate('en', 'dataFont.size', { size: '14' })).toBe('14 px');
    expect(translate('en', 'dataFont.size')).toBe('{size} px');
    expect(translate('en', 'dataFont.size', { other: 1 })).toBe('{size} px');
  });

  it('only reads own parameters', () => {
    const params: Record<string, number> = Object.create({ size: 99 }) as Record<string, number>;
    expect(translate('en', 'dataFont.size', params)).toBe('{size} px');
  });

  it('binds a locale', () => {
    expect(translatorFor('es')('dataFont.size', { size: 12 })).toBe('12 px');
  });
});

describe('placeholdersIn', () => {
  it('lists each placeholder once, sorted', () => {
    expect(placeholdersIn('{b} and {a} and {b}')).toEqual(['a', 'b']);
    expect(placeholdersIn('no placeholders {} { x }')).toEqual([]);
  });
});

describe('isLocale', () => {
  it.each([
    ['en', true],
    ['ru', true],
    ['es', true],
    ['de', false],
    ['EN', false],
    ['', false],
  ])('%s → %s', (value, expected) => {
    expect(isLocale(value)).toBe(expected);
  });
});
