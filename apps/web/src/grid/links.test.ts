import { describe, expect, it } from 'vitest';
import { firstLink, linkify, safeHref } from './links.js';

describe('safeHref', () => {
  it.each([
    ['https://example.com', 'https://example.com/'],
    ['http://example.com/a?b=1#c', 'http://example.com/a?b=1#c'],
    ['HTTPS://EXAMPLE.COM/Path', 'https://example.com/Path'],
    ['https://пример.рф/', 'https://xn--e1afmkfd.xn--p1ai/'],
  ])('accepts %s', (text, href) => {
    expect(safeHref(text)).toBe(href);
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'ftp://example.com',
    'https://user:secret@example.com',
    'not a url',
    '',
  ])('refuses %s', (text) => {
    expect(safeHref(text)).toBeUndefined();
  });
});

describe('linkify', () => {
  it('keeps text without links as one text part', () => {
    expect(linkify('just text')).toEqual([{ kind: 'text', text: 'just text' }]);
    expect(linkify('')).toEqual([]);
  });

  it('finds links among text and leaves sentence punctuation out', () => {
    expect(linkify('See https://example.com/a, then http://x.org/b.')).toEqual([
      { kind: 'text', text: 'See ' },
      { kind: 'link', text: 'https://example.com/a', href: 'https://example.com/a' },
      { kind: 'text', text: ', then ' },
      { kind: 'link', text: 'http://x.org/b', href: 'http://x.org/b' },
      { kind: 'text', text: '.' },
    ]);
  });

  it('never makes a link of other schemes, even when they look like one', () => {
    expect(linkify('javascript:alert(1)')).toEqual([{ kind: 'text', text: 'javascript:alert(1)' }]);
    expect(linkify('xhttps://example.com')).toEqual([
      { kind: 'text', text: 'xhttps://example.com' },
    ]);
    expect(linkify('https://user:pw@example.com')).toEqual([
      { kind: 'text', text: 'https://user:pw@example.com' },
    ]);
  });

  it('stops a link at quotes and angle brackets', () => {
    expect(linkify('"https://example.com/x"<b>')).toEqual([
      { kind: 'text', text: '"' },
      { kind: 'link', text: 'https://example.com/x', href: 'https://example.com/x' },
      { kind: 'text', text: '"<b>' },
    ]);
  });

  it('gives back the text when its parts are joined', () => {
    const text = 'a https://a.example/1 b https://b.example/2! c';
    expect(
      linkify(text)
        .map((part) => part.text)
        .join(''),
    ).toBe(text);
  });

  it('finds the first link', () => {
    expect(firstLink('x https://one.example y https://two.example')).toBe('https://one.example/');
    expect(firstLink('no link')).toBeUndefined();
  });
});
