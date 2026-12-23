import { LOCALES, translate, type Translate } from '../i18n/translate.js';
import type { BooleanWords, CellWords } from './cell-text.js';

/** The words cells show in the active language. */
export const cellWordsOf = (t: Translate): CellWords => ({
  true: t('grid.value.true'),
  false: t('grid.value.false'),
  list: (count) => t('grid.value.list', { count }),
});

const wordsFor = (key: 'grid.value.true' | 'grid.value.false', english: string): Set<string> =>
  new Set([english, ...LOCALES.map((locale) => translate(locale, key).toLowerCase())]);

/**
 * Words accepted as true and false when typing or pasting, in every language (so a value copied
 * from a spreadsheet in another language still pastes), lower-cased.
 */
export const BOOLEAN_WORDS: BooleanWords = {
  true: wordsFor('grid.value.true', 'true'),
  false: wordsFor('grid.value.false', 'false'),
};
