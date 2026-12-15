/**
 * Client-side offline layer for Sahby.
 *
 * Two responsibilities:
 *  1. Mirror GET responses from the data APIs into IndexedDB so authenticated
 *     reads still render while offline (network-first, cache-when-failing).
 *  2. Queue non-GET mutations while offline and replay them (FIFO) as soon as
 *     connectivity returns ("sync queue").
 *
 * Installed once by components/PwaBoot.tsx via installOfflineLayer().
 */

import { getOrCreateDeviceId } from "./device";

export type OfflineStatusEvent = CustomEvent<{
  offline: boolean;
  queued: number;
}>;

const DATA_APIS = ["/api/finance", "/api/bills", "/api/auth", "/api/personal"];
const SKIP_CACHE_QUERY = /(^|[?&])view=backup([&]|$)/;

let db: IDBDatabase | null = null;
let installed = false;

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open("sahby-offline", 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains("apiCache")) {
        d.createObjectStore("apiCache", { keyPath: "url" });
      }
      if (!d.objectStoreNames.contains("syncQueue")) {
        const s = d.createObjectStore("syncQueue", {
          keyPath: "id",
          autoIncrement: true,
        });
        s.createIndex("url", "url", { unique: false });
      }
    };
    req.onsuccess = () => {
      db = req.result;
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(
  name: "apiCache" | "syncQueue",
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const d = await (db ?? openDB());
  return new Promise<T>((resolve, reject) => {
    const tx = d.transaction(name, mode);
    const store = tx.objectStore(name);
    const rq = fn(store);
    rq.onsuccess = () => resolve(rq.result as T);
    rq.onerror = () => reject(rq.error);
  });
}

function broadcast(status: { offline: boolean; queued: number }) {
  const evt = new CustomEvent<{ offline: boolean; queued: number }>(
    "sahby:offline-status",
    { detail: status }
  );
  window.dispatchEvent(evt);
}

const OFFLINE_USER_KEY = "sahby:offline:user";

/** Active tenant id for offline namespacing (set from auth responses). */
export function getOfflineUserId(): string | null {
  try {
    return typeof window !== "undefined" ? window.localStorage.getItem(OFFLINE_USER_KEY) : null;
  } catch {
    return null;
  }
}

export function setOfflineUserId(id: string | number | null): void {
  try {
    if (typeof window === "undefined") return;
    if (id === null || id === "") window.localStorage.removeItem(OFFLINE_USER_KEY);
    else window.localStorage.setItem(OFFLINE_USER_KEY, String(id));
  } catch {
    // Storage unavailable (private mode etc.) — offline layer degrades to anon namespace.
  }
}

export interface OfflineQueueEntry {
  id: number;
  method: string;
  url: string;
  body?: string;
  ts: number;
  /** Tenant that queued this mutation. Null/absent = legacy entry — never auto-flushed. */
  ownerUserId?: string | null;
}

/**
 * Tenant namespaced cache key. The URL alone is NOT a safe key on shared
 * browsers: user B must never read user A's cached finance responses.
 */
export function offlineCacheKeyForUser(userId: string | null, fullUrl: string): string {
  return `${userId ?? "anon"}:${offlineCacheKey(fullUrl)}`;
}

/**
 * Which queued entries may replay under the CURRENT session: only entries
 * owned by the currently signed-in user. Other tenants' entries (and legacy
 * ownerless entries) are preserved untouched — never sent, never deleted.
 */
export function selectFlushableQueue<T extends { ownerUserId?: string | null }>(
  entries: T[],
  currentUserId: string | null
): T[] {
  if (!currentUserId) return [];
  return entries.filter((e) => e.ownerUserId != null && e.ownerUserId === currentUserId);
}

export function getQueuedCount(): Promise<number> {
  return Promise.resolve(
    typeof indexedDB === "undefined"
      ? 0
      : withStore<number>(
          "syncQueue",
          "readonly",
          (s) => s.count() as IDBRequest<number>
        ).catch(() => 0)
  );
}

async function cacheGet(url: string) {
  return withStore<{ url: string; body: string; status: number; ts: number } | undefined>(
    "apiCache",
    "readonly",
    (s) => s.get(url) as IDBRequest<{ url: string; body: string; status: number; ts: number } | undefined>
  ).catch(() => undefined);
}

async function cachePut(url: string, body: string, status: number) {
  return withStore("apiCache", "readwrite", (s) =>
    s.put({ url, body, status, ts: Date.now() })
  ).catch(() => undefined);
}

async function enqueue(method: string, url: string, body?: string) {
  await withStore("syncQueue", "readwrite", (s) =>
    s.add({ method, url, body, ts: Date.now(), ownerUserId: getOfflineUserId() })
  );
  const n = await getQueuedCount();
  broadcast({ offline: true, queued: n });
}

/**
 * Replays queued mutations owned by the CURRENTLY signed-in user, in order.
 * Entries belonging to another tenant (or legacy ownerless entries) are
 * preserved untouched — never sent under the wrong session, never deleted.
 * Stops on first failure (kept for retry).
 */
export async function flushSyncQueue(): Promise<void> {
  const all = await withStore<OfflineQueueEntry[]>(
    "syncQueue",
    "readonly",
    (s) => s.getAll() as IDBRequest<OfflineQueueEntry[]>
  ).catch(() => []);
  if (!all.length) return;

  const flushable = selectFlushableQueue(all, getOfflineUserId());
  for (const item of flushable) {
    try {
      const res = await fetch(item.url, {
        method: item.method,
        headers: { "Content-Type": "application/json" },
        body: item.body,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await withStore("syncQueue", "readwrite", (s) => s.delete(item.id));
    } catch {
      break;
    }
  }

  const n = await getQueuedCount();
  broadcast({ offline: false, queued: n });
}

/**
 * Cache/enqueue key for a data-API request: path + query string.
 * Keying by path alone made ?view=debts / ?view=goals / ?view=analytics
 * overwrite each other in the mirror (offline reads returned the wrong
 * view's payload). Exported for tests.
 */
export function offlineCacheKey(fullUrl: string): string {
  try {
    const u = new URL(fullUrl);
    return u.pathname + u.search;
  } catch {
    return fullUrl;
  }
}

function matchesDataApi(url: string): boolean {
  return DATA_APIS.some((p) => url === p || url.startsWith(p + "?") || url.startsWith(p + "/"));
}

/** Patches window.fetch: mirrors data-API GETs and queues offline mutations. */
export function installOfflineLayer(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  const nativeFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || (typeof input !== "string" && input instanceof Request && input.method) || "GET").toUpperCase();
    const full = url.startsWith("/") ? window.location.origin + url : url;
    const path = new URL(full, window.location.origin).pathname;
    // THREE distinct values — never conflating them broke queue replay once:
    //   requestUrl   = real API path+query (what flushSyncQueue must fetch)
    //   cacheKey     = IndexedDB mirror key, namespaced by tenant (NEVER a URL)
    //   ownerUserId  = tenant stamped on queued entries at enqueue time
    const requestUrl = offlineCacheKey(full);
    const cacheKey = offlineCacheKeyForUser(getOfflineUserId(), full);

    // Track the active tenant from auth responses so cache/queue stay
    // namespaced per user (shared-browser safety). Logout clears the marker
    // (data itself is preserved per-owner, never replayed cross-tenant).
    const tapAuthResponse = async (res: Response): Promise<void> => {
      if (path !== "/api/auth") return;
      try {
        const json = (await res.clone().json().catch(() => null)) as
          | { user?: { id?: number | string }; authenticated?: boolean; success?: boolean }
          | null;
        if (!json) return;
        if (method === "GET") {
          if (json.user?.id != null) setOfflineUserId(String(json.user.id));
          else if (json.authenticated === false) setOfflineUserId(null);
          return;
        }
        let action = "";
        try {
          action = String(JSON.parse(String(init?.body ?? "{}")).action ?? "");
        } catch {}
        if (action === "logout") setOfflineUserId(null);
        else if (json.success && json.user?.id != null) setOfflineUserId(String(json.user.id));
      } catch {}
    };

    if (!matchesDataApi(path) || url.includes("/login") || url.includes("/logout")) {
      return nativeFetch(input, init);
    }

    // Present this browser's device id so the server can enforce device
    // blocks and session-device binding on every data-API request (F8).
    try {
      const did = getOrCreateDeviceId();
      if (did) {
        const h = new Headers(init?.headers);
        h.set("x-device-id", did);
        init = { ...(init || {}), headers: h };
      }
    } catch {}

    // Mutations: attempt the network; queue when offline.
    if (method !== "GET") {
      try {
        if (!navigator.onLine) throw new Error("offline");
        const res = await nativeFetch(input, init);
        await tapAuthResponse(res);
        return res;
      } catch {
        await enqueue(method, requestUrl, init?.body ? String(init.body) : undefined);
        return Response.json({ queued: true, offline: true }, { status: 201 });
      }
    }

    // Reads: network-first, fall back to the IndexedDB mirror.
    try {
      if (!navigator.onLine) throw new Error("offline");
      const res = await nativeFetch(input, init);
      await tapAuthResponse(res);
      const body = await res.clone().text();
      if (res.ok && !SKIP_CACHE_QUERY.test(url)) {
        cachePut(cacheKey, body, res.status).catch(() => undefined);
      }
      return res;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      const cached = await cacheGet(cacheKey);
      if (cached) {
        const q = await getQueuedCount();
        broadcast({ offline: true, queued: q });
        return new Response(cached.body, {
          status: cached.status,
          headers: { "Content-Type": "application/json" },
        });
      }
      broadcast({ offline: true, queued: await getQueuedCount() });
      throw err;
    }
  };
}

// Install at module-evaluation time (runs during hydration, BEFORE any component
// effect) so early data fetches can't race ahead of the fetch patch.
if (typeof window !== "undefined") {
  installOfflineLayer();
}