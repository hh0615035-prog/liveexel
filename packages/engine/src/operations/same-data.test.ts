import { describe, expect, it } from 'vitest';
import { sameData } from './same-data.js';

describe('sameData', () => {
  it.each([
    ['equal primitives', 1, 1, true],
    ['different primitives', 1, '1', false],
    ['nulls', null, null, true],
    ['null and an object', null, {}, false],
    ['objects in another key order', { a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 }, true],
    ['an undefined key and a missing one', { a: 1, b: undefined }, { a: 1 }, true],
    ['a missing key and another key', { a: 1, b: undefined }, { a: 1, c: 2 }, false],
    ['arrays in another order', [1, 2], [2, 1], false],
    ['an array and an object', [1], { 0: 1 }, false],
    ['arrays of different length', [1], [1, 1], false],
    ['an own key and an inherited one', { toString: 1 }, {}, false],
  ])('%s', (_name, left, right, same) => {
    expect(sameData(left, right)).toBe(same);
    expect(sameData(right, left)).toBe(same);
  });

  it('counts only own keys', () => {
    const inherits = Object.assign(Object.create({ k: 1 }) as Record<string, unknown>, { j: 2 });
    expect(sameData({ k: 1 }, inherits)).toBe(false);
  });

  it('compares very deep data without overflowing the stack', () => {
    const deep = (leaf: number): unknown => {
      let value: unknown = leaf;
      for (let depth = 0; depth < 100_000; depth += 1) value = [value];
      return value;
    };
    expect(sameData(deep(1), deep(1))).toBe(true);
    expect(sameData(deep(1), deep(2))).toBe(false);
  });
});
