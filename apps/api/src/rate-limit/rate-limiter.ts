/** Outcome of counting one request against a key. */
export interface RateLimitDecision {
  readonly allowed: boolean;
  /** Requests still allowed in the current window. */
  readonly remaining: number;
  /** When the current window ends (epoch milliseconds). */
  readonly resetAtMs: number;
}

/**
 * Counts requests per key. Async so a shared store (e.g. Postgres) can implement it later;
 * the in-memory one only works for a single API process.
 */
export interface RateLimiter {
  consume(key: string): Promise<RateLimitDecision>;
}

export interface InMemoryRateLimiterOptions {
  /** Requests allowed per key per window. */
  readonly limit: number;
  readonly windowMs: number;
  /** Most keys tracked at once; bounds memory under many distinct keys. */
  readonly maxKeys: number;
  /** Injected clock (epoch milliseconds). */
  readonly now: () => number;
}

interface Window {
  count: number;
  readonly resetAtMs: number;
}

/**
 * Fixed-window counter per key, held in memory. When `maxKeys` is reached, expired windows are
 * dropped first, then the oldest window.
 */
export const createInMemoryRateLimiter = (options: InMemoryRateLimiterOptions): RateLimiter => {
  const windows = new Map<string, Window>();

  const makeRoom = (now: number): void => {
    for (const [key, window] of windows) {
      if (now >= window.resetAtMs) windows.delete(key);
    }
    while (windows.size >= options.maxKeys) {
      const oldest = windows.keys().next();
      if (oldest.done === true) break;
      windows.delete(oldest.value);
    }
  };

  return {
    consume(key) {
      const now = options.now();
      let window = windows.get(key);
      if (window === undefined || now >= window.resetAtMs) {
        windows.delete(key);
        if (windows.size >= options.maxKeys) makeRoom(now);
        window = { count: 0, resetAtMs: now + options.windowMs };
        windows.set(key, window);
      }
      window.count += 1;
      return Promise.resolve({
        allowed: window.count <= options.limit,
        remaining: Math.max(0, options.limit - window.count),
        resetAtMs: window.resetAtMs,
      });
    },
  };
};
