import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { swipeTarget, SWIPE_TABS } from "../components/SwipeNav";

const root = process.cwd();

test("swipe nav: order, direction and boundaries (RTL)", () => {
  assert.deepEqual([...SWIPE_TABS], ["/", "/day", "/debts", "/goals", "/assistant"]);
  // Swipe left (dx<0) => next
  assert.equal(swipeTarget("/", "next"), "/day");
  assert.equal(swipeTarget("/day", "next"), "/debts");
  assert.equal(swipeTarget("/assistant", "next"), null, "no wrap past the last tab");
  // Swipe right => previous
  assert.equal(swipeTarget("/assistant", "previous"), "/goals");
  assert.equal(swipeTarget("/", "previous"), null, "no wrap before the first tab");
  // Non-tab pages never swipe-navigate
  assert.equal(swipeTarget("/settings", "next"), null);
  assert.equal(swipeTarget("/bills", "next"), null);
  assert.equal(swipeTarget("/super-admin", "next"), null);
});

test("swipe nav: wired in layout with touch-target guards", () => {
  const layout = readFileSync(join(root, "app/layout.tsx"), "utf8");
  assert.equal(layout.includes("<SwipeNav />"), true);

  const swipe = readFileSync(join(root, "components/SwipeNav.tsx"), "utf8");
  assert.equal(swipe.includes("(pointer: coarse)"), true, "touch devices only");
  assert.equal(swipe.includes("touchstart"), true);
  assert.equal(swipe.includes("touchend"), true);
  assert.equal(swipe.includes("72"), true, "minimum swipe distance");
  assert.equal(swipe.includes("input, textarea, select"), true, "typing never navigates");
  assert.equal(swipe.includes('[role="dialog"]'), true, "modals block navigation");
  assert.equal(swipe.includes("router.push(target)"), true);
});
