import { describe, expect, it } from 'vitest';
import * as worker from './index.js';

describe('@livetables/worker', () => {
  it('has an empty entry module', () => {
    expect(Object.keys(worker)).toEqual([]);
  });
});
