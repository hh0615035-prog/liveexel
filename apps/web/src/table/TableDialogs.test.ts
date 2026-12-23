import { maxColumnWidth, minColumnWidth } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { sizeOf } from './TableDialogs.js';

describe('sizeOf', () => {
  it('reads a whole number of px within the limits', () => {
    expect(sizeOf('120', minColumnWidth, maxColumnWidth)).toBe(120);
    expect(sizeOf(' 80 ', minColumnWidth, maxColumnWidth)).toBe(80);
    expect(sizeOf(String(minColumnWidth), minColumnWidth, maxColumnWidth)).toBe(minColumnWidth);
    expect(sizeOf(String(maxColumnWidth), minColumnWidth, maxColumnWidth)).toBe(maxColumnWidth);
  });

  it.each(['', 'abc', '12.5', '-40', '1e3', '0x20', '12px'])('refuses %j', (text) => {
    expect(sizeOf(text, minColumnWidth, maxColumnWidth)).toBeUndefined();
  });

  it('refuses sizes outside the limits', () => {
    expect(sizeOf(String(minColumnWidth - 1), minColumnWidth, maxColumnWidth)).toBeUndefined();
    expect(sizeOf(String(maxColumnWidth + 1), minColumnWidth, maxColumnWidth)).toBeUndefined();
  });
});
