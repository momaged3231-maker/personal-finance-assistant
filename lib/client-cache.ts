// Tiny in-memory client cache for instant navigation (stale-while-revalidate).
//
// Why: every page fetched its data on mount and showed a full spinner on
// each visit, so tab-to-tab navigation felt like a page reload. With this
// cache, repeat visits paint instantly from memory and revalidate in the
// background — fresh data lands a moment later without any waiting UI.

interface CacheEntry<T> {
  data: T;
  at: number;
}

const store = new Map<string, CacheEntry<unknown>>();

export function getCached<T>(key: string, maxAgeMs = 60_000, now = Date.now()): T | null {
  const entry = store.get(key);
  if (!entry) return null;
  if (now - entry.at > maxAgeMs) return null;
  return entry.data as T;
}

export function setCached<T>(key: string, data: T, now = Date.now()): void {
  store.set(key, { data, at: now });
}

export function invalidateCache(keyPrefix: string): void {
  for (const key of [...store.keys()]) {
    if (key.startsWith(keyPrefix)) store.delete(key);
  }
}

export function clearClientCache(): void {
  store.clear();
}

/**
 * Fetch JSON with stale-while-revalidate semantics:
 * - fresh cache (< maxAgeMs): return it immediately, revalidate in background
 *   via `onRevalidated` when the network reply arrives.
 * - no fresh cache: await the network (caller shows its first-load UI).
 */
export async function fetchJsonCached<T>(
  key: string,
  url: string,
  opts: { maxAgeMs?: number; onRevalidated?: (data: T) => void } = {}
): Promise<T> {
  const maxAgeMs = opts.maxAgeMs ?? 60_000;
  const cached = getCached<T>(key, maxAgeMs);
  const doFetch = async (): Promise<T> => {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as T;
    setCached(key, json);
    return json;
  };
  if (cached) {
    void doFetch()
      .then((fresh) => opts.onRevalidated?.(fresh))
      .catch(() => {
        // Offline/stale backend: keep showing the cached snapshot.
      });
    return cached;
  }
  return doFetch();
}
