import { describe, expect, it } from 'vitest';
import { parseTsv, toTsv } from './tsv.js';

describe('toTsv', () => {
  it('joins cells with tabs and rows with Windows line breaks', () => {
    expect(
      toTsv([
        ['a', 'b'],
        ['c', 'd'],
      ]),
    ).toBe('a\tb\r\nc\td');
  });

  it('quotes cells holding tabs, line breaks or quotes, doubling the quotes', () => {
    expect(toTsv([['tab\there', 'line\nbreak', 'say "hi"', 'plain']])).toBe(
      '"tab\there"\t"line\nbreak"\t"say ""hi"""\tplain',
    );
  });

  it('writes nothing for no rows', () => {
    expect(toTsv([])).toBe('');
  });
});

describe('parseTsv', () => {
  it.each<[string, string, string[][]]>([
    ['nothing', '', []],
    ['one cell', 'a', [['a']]],
    ['Excel copy of one cell', 'a\r\n', [['a']]],
    ['Excel copy of an empty cell', '\r\n', [['']]],
    [
      'a block from Excel',
      'a\tb\r\nc\td\r\n',
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
    ],
    [
      'Unix line breaks',
      'a\tb\nc\td',
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
    ],
    ['old Mac line breaks', 'a\rb', [['a'], ['b']]],
    [
      'empty cells',
      '\t\tx\r\n\t',
      [
        ['', '', 'x'],
        ['', ''],
      ],
    ],
    ['a quoted line break', '"two\nlines"\tx', [['two\nlines', 'x']]],
    ['doubled quotes', '"say ""hi"""', [['say "hi"']]],
    ['a quote inside a field', '5" screen\tok', [['5" screen', 'ok']]],
    ['an empty quoted field', '""\tb', [['', 'b']]],
    ['ragged rows', 'a\tb\tc\r\nd', [['a', 'b', 'c'], ['d']]],
    ['a blank line in the middle', 'a\r\n\r\nb', [['a'], [''], ['b']]],
  ])('%s', (_name, text, rows) => {
    expect(parseTsv(text)).toEqual(rows);
  });

  it('reads back what toTsv writes', () => {
    const rows = [
      ['plain', 'with\ttab', 'with\r\nbreak', '"quoted"', ''],
      ['=1+1', 'ünïcödé ✓', ' spaces ', '', 'end'],
    ];
    expect(parseTsv(toTsv(rows))).toEqual(rows);
    expect(parseTsv(`${toTsv(rows)}\r\n`)).toEqual(rows);
  });
});
