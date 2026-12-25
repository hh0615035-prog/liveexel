// The proxy's response cache: shared by everyone who asks for the same request (same method,
// normalized URL and secret), so a block that many cells use costs one upstream call per TTL. An
// entry is fresh for the block's TTL and may then still stand in for a failed upstream call for
// proxyStaleIfErrorSeconds (stale-if-error). In memory, bounded by entry count and bytes, least
// recently used first out; a store shared between processes can implement the same interface.
import {
  maxProxyCacheBytes,
  maxProxyCacheEntries,
  type ProxyContentType,
} from '@livetables/contracts';

export interface CachedResponse {
  readonly status: number;
  readonly contentType: ProxyContentType;
  readonly body: string;
  readonly storedAtMs: number;
  /** Fresh until storedAtMs + freshMs. */
  readonly freshMs: number;
  /** Usable after a failed call until storedAtMs + freshMs + staleMs. */
  readonly staleMs: number;
}

export interface ProxyCache {
  get(key: string): CachedResponse | undefined;
  set(key: string, entry: CachedResponse): void;
}

export interface MemoryProxyCacheOptions {
  readonly maxEntries?: number;
  readonly maxBytes?: number;
  readonly now?: () => number;
}

const sizeOf = (key: string, entry: CachedResponse): number =>
  Buffer.byteLength(key) + Buffer.byteLength(entry.body);

export const createMemoryProxyCache = (options: MemoryProxyCacheOptions = {}): ProxyCache => {
  const maxEntries = options.maxEntries ?? maxProxyCacheEntries;
  const maxBytes = options.maxBytes ?? maxProxyCacheBytes;
  const now = options.now ?? Date.now;
  const entries = new Map<string, CachedResponse>();
  let bytes = 0;

  const remove = (key: string): void => {
    const entry = entries.get(key);
    if (entry === undefined) return;
    entries.delete(key);
    bytes -= sizeOf(key, entry);
  };

  return {
    get(key) {
      const entry = entries.get(key);
      if (entry === undefined) return undefined;
      if (now() >= entry.storedAtMs + entry.freshMs + entry.staleMs) {
        remove(key);
        return undefined;
      }
      // Most recently used goes to the end.
      entries.delete(key);
      entries.set(key, entry);
      return entry;
    },
    set(key, entry) {
      remove(key);
      const size = sizeOf(key, entry);
      if (size > maxBytes || maxEntries < 1) return;
      entries.set(key, entry);
      bytes += size;
      for (const oldest of entries.keys()) {
        if (entries.size <= maxEntries && bytes <= maxBytes) break;
        remove(oldest);
      }
    },
  };
};

/** True while an entry may be served without asking upstream. */
export const isFresh = (entry: CachedResponse, nowMs: number): boolean =>
  nowMs < entry.storedAtMs + entry.freshMs;
