import { describe, expect, it } from 'vitest';
import { fillTemplate, hasPlaceholderInOrigin, placeholdersOf } from './templates.js';

describe('placeholdersOf', () => {
  it('lists port names in order of first appearance, once each', () => {
    expect(placeholdersOf('{b} and {a} and {b} and {a_1}')).toEqual(['b', 'a', 'a_1']);
  });

  it('treats anything that is not {portKey} as literal text', () => {
    expect(placeholdersOf('{1} { a } {a.b} {} {{ x')).toEqual([]);
    expect(placeholdersOf('${x}')).toEqual(['x']);
  });
});

describe('fillTemplate', () => {
  it('substitutes text in one pass and never re-reads filled values', () => {
    const values: Record<string, string> = { a: '{b}', b: 'B' };
    expect(fillTemplate('{a}-{b}-{a}', (name) => values[name] ?? '?')).toBe('{b}-B-{b}');
  });

  it('keeps $ and other text literal, so nothing is interpreted', () => {
    expect(fillTemplate('$&${x}$1', () => '$`')).toBe('$&$$`$1');
  });
});

describe('hasPlaceholderInOrigin', () => {
  it.each([
    ['https://api.example.com/{path}?q={q}#{f}', false],
    ['https://api.example.com?q={q}', false],
    ['https://api.example.com#{f}', false],
    ['https://api.example.com', false],
    ['https://{host}/x', true],
    ['https://{host}', true],
    ['https://api.{zone}.example.com/x', true],
    ['https://api.example.com:{port}/x', true],
    ['https://user:{password}@api.example.com/x', true],
    ['https://api.example.com@{host}/x', true],
    ['https://api.example.com\\{host}/x', true],
    ['https://{1}.example.com/x', true],
  ])('%s → %s', (template, expected) => {
    expect(hasPlaceholderInOrigin(template)).toBe(expected);
  });
});
