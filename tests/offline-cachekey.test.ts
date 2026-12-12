import test from "node:test";
import assert from "node:assert/strict";

import { offlineCacheKey } from "../lib/offline";

test("offline cache key distinguishes data-API views (path-only key overwrote views)", () => {
  const base = "https://sahby.app";
  const dashboard = offlineCacheKey(`${base}/api/finance`);
  const debts = offlineCacheKey(`${base}/api/finance?view=debts`);
  const goals = offlineCacheKey(`${base}/api/finance?view=goals`);
  const day = offlineCacheKey(`${base}/api/finance?view=day&date=2026-12-12`);
  assert.equal(new Set([dashboard, debts, goals, day]).size, 4);
  assert.equal(debts, "/api/finance?view=debts");
  assert.equal(day, "/api/finance?view=day&date=2026-12-12");
});

test("same URL produces the same key (stable mirror hits)", () => {
  const a = offlineCacheKey("https://sahby.app/api/bills?view=upcoming&days=7");
  const b = offlineCacheKey("https://sahby.app/api/bills?view=upcoming&days=7");
  assert.equal(a, b);
});

test("cache key drops origin and fragment, keeps query", () => {
  assert.equal(offlineCacheKey("https://x.test/api/personal?x=1#frag"), "/api/personal?x=1");
});

test("unparseable input falls back to the raw string", () => {
  assert.equal(offlineCacheKey("not a url"), "not a url");
});
