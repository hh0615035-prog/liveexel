import { describe, expect, it } from 'vitest';
import { createMemoryProxyCache, isFresh, type CachedResponse } from './cache.js';

const entry = (body: string, storedAtMs = 0): CachedResponse => ({
  status: 200,
  contentType: 'json',
  body,
  storedAtMs,
  freshMs: 1_000,
  staleMs: 10_000,
});

describe('createMemoryProxyCache', () => {
  it('keeps an entry through its stale window, then forgets it', () => {
    let now = 0;
    const cache = createMemoryProxyCache({ now: () => now });
    cache.set('k', entry('{}'));
    expect(isFresh(entry('{}'), 999)).toBe(true);
    expect(isFresh(entry('{}'), 1_000)).toBe(false);
    now = 10_999;
    expect(cache.get('k')?.body).toBe('{}');
    now = 11_000;
    expect(cache.get('k')).toBeUndefined();
  });

  it('drops the least recently used entry beyond the entry limit', () => {
    const cache = createMemoryProxyCache({ maxEntries: 2, now: () => 0 });
    cache.set('a', entry('1'));
    cache.set('b', entry('2'));
    cache.get('a');
    cache.set('c', entry('3'));
    expect(cache.get('a')?.body).toBe('1');
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('c')?.body).toBe('3');
  });

  it('stays within its byte budget and skips entries larger than it', () => {
    const cache = createMemoryProxyCache({ maxBytes: 20, now: () => 0 });
    cache.set('a', entry('x'.repeat(10)));
    cache.set('b', entry('y'.repeat(10)));
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')?.body).toHaveLength(10);
    cache.set('big', entry('z'.repeat(50)));
    expect(cache.get('big')).toBeUndefined();
    expect(cache.get('b')).toBeDefined();
  });

  it('replaces an entry stored under the same key', () => {
    const cache = createMemoryProxyCache({ now: () => 0 });
    cache.set('k', entry('old'));
    cache.set('k', entry('new'));
    expect(cache.get('k')?.body).toBe('new');
  });
});
