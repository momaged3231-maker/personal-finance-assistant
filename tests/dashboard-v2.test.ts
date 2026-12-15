import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

import { sparklinePoints } from "../components/dashboard/Sparkline";
import { budgetPercent } from "../components/dashboard/BulletBar";

const root = process.cwd();

test("phase 3: sparkline geometry (padding, scaling, degenerate inputs)", () => {
  assert.equal(sparklinePoints([]), "");
  const flat = sparklinePoints([5, 5, 5], 100, 32, 2)
    .split(" ")
    .map((p) => p.split(",").map(Number));
  assert.equal(flat.length, 3);
  assert.equal(flat[0][1], flat[2][1], "flat series stays level");
  assert.equal(flat[0][0], 2, "starts at padding");
  assert.equal(flat[2][0], 98, "ends at width-padding");

  const rising = sparklinePoints([0, 50, 100], 100, 32, 2)
    .split(" ")
    .map((p) => p.split(",").map(Number));
  assert.equal(rising[0][1] > rising[2][1], true, "higher value paints higher (smaller y)");
  assert.equal(rising[2][1], 2, "max touches top padding");
});

test("phase 3: budget percent clamps and handles zero limits", () => {
  assert.equal(budgetPercent(50, 100), 50);
  assert.equal(budgetPercent(150, 100), 150);
  assert.equal(budgetPercent(10, 0), 0);
  assert.equal(budgetPercent(0, 100), 0);
});

test("phase 3: dashboard v2 + analytics bullets + brand guidelines wired", () => {
  const dashboard = readFileSync(join(root, "app/_home/dashboard.tsx"), "utf8");
  assert.equal(dashboard.includes("المتاح لك"), true, "available-money tile");
  assert.equal(dashboard.includes("<Sparkline"), true);
  assert.equal(dashboard.includes("<BulletBar"), true, "budget bullets on dashboard");
  assert.equal(dashboard.includes("dailySparkline"), true);
  assert.equal(dashboard.includes("totalObligations"), true);

  const route = readFileSync(join(root, "app/api/finance/route.ts"), "utf8");
  assert.equal(route.includes("getObligationsOverview(userId)"), true);
  assert.equal(route.includes("dailySparkline"), true);
  assert.equal(route.includes("available: obligations.available"), true);

  const analytics = readFileSync(join(root, "app/analytics/page.tsx"), "utf8");
  assert.equal(analytics.includes("<BulletBar"), true, "analytics uses bullet charts");
  assert.equal(analytics.includes("maintenanceIncome"), false, "commission aggregation gone");

  assert.equal(existsSync(join(root, "docs/brand-guidelines.md")), true);
  const brand = readFileSync(join(root, "docs/brand-guidelines.md"), "utf8");
  assert.equal(brand.includes("Logo usage"), true);
  assert.equal(brand.includes("check:tokens"), true);
});
