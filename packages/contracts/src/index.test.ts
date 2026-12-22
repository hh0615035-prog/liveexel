import { describe, expect, it } from 'vitest';
import { packageName } from './index.js';

describe('@livetables/contracts', () => {
  it('exposes its package name', () => {
    expect(packageName).toBe('@livetables/contracts');
  });
});
