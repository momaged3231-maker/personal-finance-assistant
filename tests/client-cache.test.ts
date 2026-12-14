import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

import { getCached, setCached, invalidateCache, clearClientCache } from "../lib/client-cache";

const root = process.cwd();

test("client cache: set/get, TTL expiry, prefix invalidation, clear", () => {
  clearClientCache();
  const t0 = 1_000_000;
  setCached("finance", { a: 1 }, t0);
  assert.deepEqual(getCached("finance", 60_000, t0 + 1000), { a: 1 });
  assert.equal(getCached("finance", 60_000, t0 + 61_000), null, "expired after TTL");

  setCached("finance", { a: 2 }, t0);
  setCached("day:2026-12-14", { d: 1 }, t0);
  setCached("debts", { x: 1 }, t0);
  invalidateCache("finance");
  assert.equal(getCached("finance", 60_000, t0), null);
  assert.deepEqual(getCached("day:2026-12-14", 60_000, t0), { d: 1 }, "other keys survive");
  invalidateCache("day:");
  assert.equal(getCached("day:2026-12-14", 60_000, t0), null);
  clearClientCache();
  assert.equal(getCached("debts", 60_000, t0), null);
});

test("rocket navigation: instant loading shell + cached dashboard/day paints", () => {
  assert.equal(existsSync(join(root, "app/loading.tsx")), true, "instant route shell exists");
  const loading = readFileSync(join(root, "app/loading.tsx"), "utf8");
  assert.equal(loading.includes("motion-safe:animate-pulse"), true, "reduced-motion-safe skeleton");

  const dashboard = readFileSync(join(root, "app/_home/dashboard.tsx"), "utf8");
  assert.equal(dashboard.includes('getCached<DashboardData>("finance"'), true, "dashboard paints from cache");
  assert.equal(dashboard.includes("duration-100"), true, "no 300ms entry fade");

  const day = readFileSync(join(root, "app/day/page.tsx"), "utf8");
  assert.equal(day.includes('getCached<DayData>(cacheKey'), true, "day view paints from cache");
});
