// The proxy's per-user and per-workspace request limits in the worker process: a fixed window
// per key, in memory (the API has its own for its process; apps may not import each other).
import { maxRateLimiterKeys, rateLimitWindowSeconds } from '@livetables/contracts';
import type { ProxyRateLimiter } from '@livetables/server-core/proxy';

export const createWindowLimiter = (
  limit: number,
  now: () => number,
  windowMillis: number = rateLimitWindowSeconds * 1000,
  maxKeys: number = maxRateLimiterKeys,
): ProxyRateLimiter => {
  const windows = new Map<string, { count: number; readonly endsAt: number }>();
  return {
    consume: (key) => {
      const at = now();
      let window = windows.get(key);
      if (window === undefined || at >= window.endsAt) {
        windows.delete(key);
        if (windows.size >= maxKeys) {
          for (const [other, open] of windows) if (at >= open.endsAt) windows.delete(other);
          const oldest = windows.keys().next();
          if (windows.size >= maxKeys && oldest.done !== true) windows.delete(oldest.value);
        }
        window = { count: 0, endsAt: at + windowMillis };
        windows.set(key, window);
      }
      window.count += 1;
      return Promise.resolve({ allowed: window.count <= limit });
    },
  };
};
