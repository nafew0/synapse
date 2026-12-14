import type { Cluster, Redis } from 'ioredis';
import { ioredisClient } from '~/cache/redisClients';

/** Short-lived shared state for the web reader: cached pages, blocked hosts, per-host counters. */
export interface WebReaderStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSec: number): Promise<void>;
  /** Increments a counter; the expiry starts with the first increment. */
  incr(key: string, ttlSec: number): Promise<number>;
}

interface MemoryEntry {
  value: string;
  expiresAt: number;
}

const MEMORY_MAX_ENTRIES = 1000;

export function createRedisStore(client: Redis | Cluster): WebReaderStore {
  return {
    get: (key) => client.get(key),
    set: async (key, value, ttlSec) => {
      await client.set(key, value, 'EX', ttlSec);
    },
    incr: async (key, ttlSec) => {
      const count = await client.incr(key);
      if (count === 1) {
        await client.expire(key, ttlSec);
      }
      return count;
    },
  };
}

/** A per-process store for installs without Redis; entries expire and the oldest are evicted. */
export function createMemoryStore(now: () => number = Date.now): WebReaderStore {
  const entries = new Map<string, MemoryEntry>();

  const read = (key: string): MemoryEntry | undefined => {
    const entry = entries.get(key);
    if (entry && entry.expiresAt <= now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };

  const write = (key: string, value: string, expiresAt: number): void => {
    entries.delete(key);
    entries.set(key, { value, expiresAt });
    if (entries.size <= MEMORY_MAX_ENTRIES) {
      return;
    }
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) {
      entries.delete(oldest);
    }
  };

  return {
    get: async (key) => read(key)?.value ?? null,
    set: async (key, value, ttlSec) => write(key, value, now() + ttlSec * 1000),
    incr: async (key, ttlSec) => {
      const entry = read(key);
      const count = Number(entry?.value ?? 0) + 1;
      write(key, String(count), entry?.expiresAt ?? now() + ttlSec * 1000);
      return count;
    },
  };
}

let memoryStore: WebReaderStore | null = null;

/** Redis when the app uses it, so every instance shares the cache; otherwise one in-process store. */
export function getWebReaderStore(): WebReaderStore {
  if (ioredisClient) {
    return createRedisStore(ioredisClient);
  }
  memoryStore ??= createMemoryStore();
  return memoryStore;
}
