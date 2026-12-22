import { describe, expect, it } from 'vitest';
import { IdMinHeap, compareIds } from './min-heap.js';

describe('compareIds', () => {
  it.each([
    ['a', 'b', -1],
    ['b', 'a', 1],
    ['a', 'a', 0],
    ['B', 'a', -1],
    ['10', '9', -1],
    ['a', 'ab', -1],
  ] as const)('compareIds(%s, %s) = %s', (a, b, expected) => {
    expect(compareIds(a, b)).toBe(expected);
  });
});

describe('IdMinHeap', () => {
  it('pops IDs in ascending order, duplicates included', () => {
    const heap = new IdMinHeap<string>();
    const input = ['m', 'c', 'x', 'a', 'c', 'z', 'b', 'q', 'a', 'k'];
    for (const id of input) heap.push(id);
    expect(heap.size).toBe(input.length);

    const out: string[] = [];
    for (let id = heap.pop(); id !== undefined; id = heap.pop()) out.push(id);
    expect(out).toEqual([...input].sort(compareIds));
    expect(heap.size).toBe(0);
    expect(heap.pop()).toBeUndefined();
  });

  it('stays ordered when pushes and pops interleave', () => {
    const heap = new IdMinHeap<string>();
    const reference: string[] = [];
    let state = 1;
    for (let step = 0; step < 2_000; step += 1) {
      state = (state * 48_271) % 2_147_483_647;
      if (state % 3 === 0 && reference.length > 0) {
        reference.sort(compareIds);
        expect(heap.pop()).toBe(reference.shift());
      } else {
        const id = `id${String(state % 500)}`;
        heap.push(id);
        reference.push(id);
      }
    }
    expect(heap.size).toBe(reference.length);
  });
});
