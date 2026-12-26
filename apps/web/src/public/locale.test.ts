import { describe, expect, it } from 'vitest';
import { browserLocale } from './locale.js';

describe('browserLocale', () => {
  it.each([
    [['ru-RU', 'en'], 'ru'],
    [['de-DE', 'es-MX'], 'es'],
    [['EN-gb'], 'en'],
    [['de', 'fr'], 'en'],
    [[], 'en'],
  ])('picks a language from %j', (languages, locale) => {
    expect(browserLocale(languages)).toBe(locale);
  });
});
