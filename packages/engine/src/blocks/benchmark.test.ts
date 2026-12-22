import { describe, expect, it } from 'vitest';
import { prepareBlock } from './registry.js';
import { NODE_ID, NOW, num, run, valueOf } from './test-kit.js';

const ADDITIONS = 10_000;
/** Generous on purpose (slow CI machines); measured locally it is far lower (see the P10 report). */
const THRESHOLD_MS = 2_000;

/** Wall-clock time of `work` in ms. Tests only: engine code never reads the clock. */
const timed = (work: () => void): number => {
  const start = Date.now();
  work();
  return Date.now() - start;
};

describe('benchmark: decimal additions', () => {
  it(`${String(ADDITIONS)} independent additions through evaluateBlock finish within ${String(THRESHOLD_MS)} ms`, () => {
    const results: string[] = [];
    const elapsed = timed(() => {
      for (let i = 0; i < ADDITIONS; i += 1) {
        const outcome = run(
          'math',
          { op: 'add' },
          { left: num(`${String(i)}.25`), right: num('0.5') },
        );
        const value = valueOf(outcome);
        results.push(value.type === 'number' ? value.value : '');
      }
    });
    expect(results[0]).toBe('0.75');
    expect(results[ADDITIONS - 1]).toBe(`${String(ADDITIONS - 1)}.75`);
    expect(elapsed).toBeLessThan(THRESHOLD_MS);
  });

  it(`${String(ADDITIONS)} additions on a prepared block finish within ${String(THRESHOLD_MS)} ms`, () => {
    const prepared = prepareBlock({ id: NODE_ID, kind: 'math', config: { op: 'add' } });
    if (!prepared.ok) throw new Error('math add must prepare');
    const elapsed = timed(() => {
      for (let i = 0; i < ADDITIONS; i += 1) {
        prepared.block.evaluate({ left: num(String(i)), right: num('0.1') }, { now: NOW });
      }
    });
    expect(elapsed).toBeLessThan(THRESHOLD_MS);
  });
});
