import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  offlineCacheKeyForUser,
  selectFlushableQueue,
  type OfflineQueueEntry,
} from "../lib/offline";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const entry = (id: number, ownerUserId: string | null): OfflineQueueEntry => ({
  id,
  method: "POST",
  url: "/api/finance",
  body: "{}",
  ts: id,
  ownerUserId,
});

test("cache keys are namespaced per tenant (same URL, different users)", () => {
  const url = "https://x.test/api/finance?view=debts";
  const ka = offlineCacheKeyForUser("7", url);
  const kb = offlineCacheKeyForUser("9", url);
  const anon = offlineCacheKeyForUser(null, url);
  assert.equal(new Set([ka, kb, anon]).size, 3);
  assert.equal(ka, "7:/api/finance?view=debts");
  assert.equal(offlineCacheKeyForUser("7", url), ka, "stable for same user+url");
});

test("flushable selection: only current owner's entries replay", () => {
  const entries = [entry(1, "7"), entry(2, "9"), entry(3, "7"), entry(4, null)];
  assert.deepEqual(selectFlushableQueue(entries, "7").map((e) => e.id), [1, 3]);
  assert.deepEqual(selectFlushableQueue(entries, "9").map((e) => e.id), [2]);
});

test("flushable selection: logged-out flushes nothing; legacy ownerless entries never flush", () => {
  const entries = [entry(1, "7"), entry(2, null), { id: 3, method: "POST", url: "/api/finance", ts: 3 } as OfflineQueueEntry];
  assert.deepEqual(selectFlushableQueue(entries, null), []);
  assert.deepEqual(selectFlushableQueue(entries, "7").map((e) => e.id), [1]);
});

test("F2 regression: queued mutations store the REAL request URL, never the tenant cache key", () => {
  const src = readFileSync(join(root, "lib/offline.ts"), "utf8");
  assert.equal(src.includes("await enqueue(method, requestUrl"), true, "enqueue must receive the real API path+query");
  assert.equal(src.includes("await enqueue(method, cacheKey"), false, "tenant-namespaced cache key must never be used as the replay URL");
  assert.equal(src.includes("const requestUrl = offlineCacheKey(full);"), true);
  assert.equal(src.includes("const cacheKey = offlineCacheKeyForUser(getOfflineUserId(), full);"), true);
});

test("regression: queue stamps owner, flush filters by current user, logout only clears marker", () => {
  const src = readFileSync(join(root, "lib/offline.ts"), "utf8");
  assert.equal(src.includes("ownerUserId: getOfflineUserId()"), true, "enqueue must stamp the owner");
  assert.equal(src.includes("selectFlushableQueue(all, getOfflineUserId())"), true, "flush must filter by current session user");
  assert.equal(src.includes("offlineCacheKeyForUser(getOfflineUserId(), full)"), true, "cache must be user-namespaced");
  assert.equal(src.includes('action === "logout"'), true, "logout clears only the marker (data preserved per-owner)");
  // Never wipe the stores on logout (pending mutations of the owner must survive):
  assert.equal(src.includes("deleteDatabase"), false);
});
