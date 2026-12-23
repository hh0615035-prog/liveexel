import { describe, expect, it } from 'vitest';
import { guardCsvField, parseCsv, toCsv, unguardCsvField } from './csv.js';

const fieldsOf = (text: string, delimiter: Parameters<typeof parseCsv>[1] = 'comma') =>
  parseCsv(text, delimiter).records.map((record) => record.fields);

describe('parseCsv', () => {
  it('splits records by line breaks and fields by the chosen delimiter', () => {
    expect(fieldsOf('a,b\r\nc,d\ne,f\rg,h')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
      ['e', 'f'],
      ['g', 'h'],
    ]);
    expect(fieldsOf('a;b,c\n', 'semicolon')).toEqual([['a', 'b,c']]);
    expect(fieldsOf('a\tb\n', 'tab')).toEqual([['a', 'b']]);
    expect(fieldsOf('a|b\n', 'pipe')).toEqual([['a', 'b']]);
  });

  it('reads quoted fields with delimiters, doubled quotes and line breaks inside', () => {
    expect(fieldsOf('"a,b","say ""hi""","two\nlines"\n')).toEqual([
      ['a,b', 'say "hi"', 'two\nlines'],
    ]);
  });

  it('keeps empty fields, but an empty line gives no record and a final line break adds none', () => {
    expect(fieldsOf('a,,b\n\n,\n')).toEqual([
      ['a', '', 'b'],
      ['', ''],
    ]);
    expect(fieldsOf('')).toEqual([]);
    expect(fieldsOf('a')).toEqual([['a']]);
  });

  it('drops a byte order mark at the start', () => {
    expect(fieldsOf('\uFEFFname\nx')).toEqual([['name'], ['x']]);
  });

  it('is lenient with quotes that do not start a field', () => {
    expect(fieldsOf('5" pipe,"a"b\n')).toEqual([['5" pipe', 'ab']]);
  });

  it('numbers each record by the line it starts on, counting line breaks inside quotes', () => {
    const parsed = parseCsv('h1,h2\r\n"x\r\ny",1\r\n\r\nz,2\n', 'comma');
    expect(parsed.records.map((record) => record.line)).toEqual([1, 2, 5]);
    expect(parseCsv('a\rb\r\rc', 'comma').records.map((record) => record.line)).toEqual([1, 2, 4]);
  });

  it('reports a quoted field that never closes by the line its record starts on', () => {
    const parsed = parseCsv('a,b\nc,d\ne,"open\nmore\n', 'comma');
    expect(parsed.records.map((record) => record.fields)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(parsed.unclosedQuoteLine).toBe(3);
    expect(parseCsv('a,b\n', 'comma').unclosedQuoteLine).toBeUndefined();
  });
});

describe('guardCsvField', () => {
  it.each(['=1+2', '+1', '-1', '@SUM(A1)', '\tcmd', '\rcmd', '-5', '=HYPERLINK("x")'])(
    'prefixes %j with a single quote',
    (text) => {
      expect(guardCsvField(text)).toBe(`'${text}`);
    },
  );

  it.each(['1', 'abc', ' =1', "'=1", '', '5-3', 'a@b'])('leaves %j as it is', (text) => {
    expect(guardCsvField(text)).toBe(text);
  });

  it('is undone by unguardCsvField, which leaves other quotes alone', () => {
    for (const text of ['=1+2', '-5', '@x', '\tx', '\rx', 'plain', "'quoted"]) {
      expect(unguardCsvField(guardCsvField(text))).toBe(text);
    }
    expect(unguardCsvField("'abc")).toBe("'abc");
    expect(unguardCsvField("''=1")).toBe("''=1");
  });
});

describe('toCsv', () => {
  it('writes a byte order mark, Windows line breaks and a final line break', () => {
    expect(
      toCsv(
        [
          ['a', 'b'],
          ['c', 'd'],
        ],
        'comma',
      ),
    ).toBe('\uFEFFa,b\r\nc,d\r\n');
  });

  it('quotes fields with the delimiter, quotes or line breaks, and only those', () => {
    expect(toCsv([['a,b', 'say "hi"', 'x\ny', 'a;b']], 'comma')).toBe(
      '\uFEFF"a,b","say ""hi""","x\ny",a;b\r\n',
    );
    expect(toCsv([['a,b', 'a;b']], 'semicolon')).toBe('\uFEFFa,b;"a;b"\r\n');
  });

  it('guards every field against formulas before quoting it', () => {
    expect(toCsv([['=1,2', '-3', '@x', '\tt', 'ok']], 'comma')).toBe(
      "\uFEFF\"'=1,2\",'-3,'@x,'\tt,ok\r\n",
    );
    expect(toCsv([['\rx']], 'comma')).toBe('\uFEFF"\'\rx"\r\n');
  });

  it('is read back by parseCsv as the guarded fields', () => {
    const rows = [
      ['name', 'note'],
      ['a,b', 'line\r\nbreak'],
      ['=SUM(A1)', 'say "hi"'],
    ];
    for (const delimiter of ['comma', 'semicolon', 'tab', 'pipe'] as const) {
      const back = parseCsv(toCsv(rows, delimiter), delimiter).records.map((record) =>
        record.fields.map(unguardCsvField),
      );
      expect(back).toEqual(rows);
    }
  });
});
