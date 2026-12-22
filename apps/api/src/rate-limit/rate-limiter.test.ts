import { describe, expect, it } from 'vitest';
import { createInMemoryRateLimiter } from './rate-limiter.js';

const clock = (start = 0) => {
  let time = start;
  return { now: () => time, advance: (ms: number) => void (time += ms) };
};

describe('createInMemoryRateLimiter', () => {
  it('allows `limit` requests per window, then denies', async () => {
    const { now } = clock();
    const limiter = createInMemoryRateLimiter({ limit: 2, windowMs: 1000, maxKeys: 10, now });
    expect(await limiter.consume('k')).toEqual({ allowed: true, remaining: 1, resetAtMs: 1000 });
    expect(await limiter.consume('k')).toEqual({ allowed: true, remaining: 0, resetAtMs: 1000 });
    expect(await limiter.consume('k')).toEqual({ allowed: false, remaining: 0, resetAtMs: 1000 });
  });

  it('starts a new window once the old one ends', async () => {
    const { now, advance } = clock();
    const limiter = createInMemoryRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 10, now });
    await limiter.consume('k');
    expect((await limiter.consume('k')).allowed).toBe(false);
    advance(999);
    expect((await limiter.consume('k')).allowed).toBe(false);
    advance(1);
    expect(await limiter.consume('k')).toEqual({ allowed: true, remaining: 0, resetAtMs: 2000 });
  });

  it('counts keys independently', async () => {
    const { now } = clock();
    const limiter = createInMemoryRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 10, now });
    expect((await limiter.consume('ip:a')).allowed).toBe(true);
    expect((await limiter.consume('ip:b')).allowed).toBe(true);
    expect((await limiter.consume('user:a')).allowed).toBe(true);
    expect((await limiter.consume('ip:a')).allowed).toBe(false);
  });

  it('never tracks more than maxKeys, dropping expired windows first', async () => {
    const { now, advance } = clock();
    const limiter = createInMemoryRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 2, now });
    await limiter.consume('old');
    advance(1000);
    await limiter.consume('a');
    await limiter.consume('b');
    // "old" expired and was dropped to make room; "a" is still limited.
    expect((await limiter.consume('a')).allowed).toBe(false);
  });

  it('evicts the oldest window when every tracked window is still active', async () => {
    const { now } = clock();
    const limiter = createInMemoryRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 2, now });
    await limiter.consume('a');
    await limiter.consume('b');
    await limiter.consume('c');
    expect((await limiter.consume('a')).allowed).toBe(true);
    expect((await limiter.consume('c')).allowed).toBe(false);
  });
});
