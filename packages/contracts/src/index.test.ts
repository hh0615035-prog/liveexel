import { describe, expect, it } from 'vitest';
import { maxRepeatIterations, packageName } from './index.js';

describe('@livetables/contracts', () => {
  it('exposes its package name', () => {
    expect(packageName).toBe('@livetables/contracts');
  });

  it('re-exports the limits', () => {
    expect(maxRepeatIterations).toBe(1000);
  });
});
