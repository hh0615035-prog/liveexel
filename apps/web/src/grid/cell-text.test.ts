import type { CellValue } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { translatorFor } from '../i18n/translate.js';
import { booleanOf, canonicalText, guardFormula, jsonOf, sameValue } from './cell-text.js';
import { BOOLEAN_WORDS, cellWordsOf } from './words.js';

const words = cellWordsOf(translatorFor('en'));

describe('canonicalText', () => {
  it.each<[CellValue, string]>([
    [{ type: 'empty' }, ''],
    [{ type: 'number', value: '-12.50' }, '-12.50'],
    [{ type: 'text', value: '<b>not markup</b>' }, '<b>not markup</b>'],
    [{ type: 'boolean', value: true }, 'TRUE'],
    [{ type: 'boolean', value: false }, 'FALSE'],
    [{ type: 'datetime', value: '2026-12-23T10:00:00Z' }, '2026-12-23T10:00:00Z'],
    [{ type: 'currency', amount: '12.6', currency: 'USD' }, '12.6 USD'],
    [{ type: 'json', value: { a: [1, 'x'] } }, '{"a":[1,"x"]}'],
    [{ type: 'array', items: [{ type: 'empty' }, { type: 'empty' }] }, 'List (2)'],
  ])('%j → %s', (cell, text) => {
    expect(canonicalText(cell, words)).toBe(text);
  });

  it('uses the active language for words', () => {
    const russian = cellWordsOf(translatorFor('ru'));
    expect(canonicalText({ type: 'boolean', value: true }, russian)).toBe('ИСТИНА');
    expect(canonicalText({ type: 'array', items: [] }, cellWordsOf(translatorFor('es')))).toBe(
      'Lista (0)',
    );
  });
});

describe('guardFormula', () => {
  it.each([
    ['=SUM(A1:A2)', "'=SUM(A1:A2)"],
    ['+1+1', "'+1+1"],
    ['-cmd', "'-cmd"],
    ['@SUM(1)', "'@SUM(1)"],
    ['\tx', "'\tx"],
    ['\rx', "'\rx"],
    ['-5 USD', "'-5 USD"],
    ['plain', 'plain'],
    ['a=b', 'a=b'],
  ])('%j is copied as %j', (text, copied) => {
    expect(guardFormula(text)).toBe(copied);
  });

  it.each(['-5', '-5.25', '-5,25'])('leaves the plain number %j alone', (text) => {
    expect(guardFormula(text)).toBe(text);
  });
});

describe('booleanOf', () => {
  it.each([
    ['TRUE', true],
    [' false ', false],
    ['истина', true],
    ['FALSO', false],
  ])('%j → %s', (text, value) => {
    expect(booleanOf(text, BOOLEAN_WORDS)).toBe(value);
  });

  it('refuses other words', () => {
    expect(booleanOf('yes', BOOLEAN_WORDS)).toBeUndefined();
  });
});

describe('jsonOf', () => {
  it('reads JSON checked by the contracts', () => {
    expect(jsonOf('{"a": [1, null]}')).toEqual({ type: 'json', value: { a: [1, null] } });
    expect(jsonOf('"text"')).toEqual({ type: 'json', value: 'text' });
  });

  it.each(['{a: 1}', '1e400', '[1, -1e999]'])('refuses %j', (text) => {
    // JSON.parse reads the last two as Infinity, which the contracts' JSON type refuses.
    expect(jsonOf(text)).toBeUndefined();
  });
});

describe('sameValue', () => {
  it('compares plain data deeply, ignoring key order', () => {
    expect(sameValue({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameValue([1], { 0: 1 })).toBe(false);
    expect(sameValue([1, 2], [1])).toBe(false);
    expect(sameValue(null, {})).toBe(false);
    expect(sameValue('1', 1)).toBe(false);
  });
});
