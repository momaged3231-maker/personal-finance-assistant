import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

test("design system: warm editorial tokens + bento utilities are defined", () => {
  const css = readFileSync(join(root, "app/globals.css"), "utf8");
  for (const token of [
    "--sahby-paper",
    "--sahby-surface",
    "--sahby-ink",
    "--sahby-line",
    "--sahby-green",
    "--sahby-gold",
  ]) {
    assert.equal(css.includes(token), true, token);
  }
  for (const util of [
    ".bento-grid",
    ".bento-card",
    ".bento-hero",
    ".bento-half",
    ".editorial-kicker",
    ".editorial-title",
    ".gold-rule",
    ".ink-stat",
  ]) {
    assert.equal(css.includes(util), true, util);
  }
  // Legacy dark palette is remapped centrally, not left to break contrast.
  assert.equal(css.includes('body [class*="bg-slate-900"]'), true);
  assert.equal(css.includes('body [class*="text-white"]'), true);
  assert.equal(css.includes("prefers-reduced-motion"), true);
  assert.equal(css.includes("#F6F1E7"), true, "sand paper background");
});

test("design system: dashboard uses the bento hero + grid; layout uses paper theme color", () => {
  const dashboard = readFileSync(join(root, "app/_home/dashboard.tsx"), "utf8");
  assert.equal(dashboard.includes("bento-card bento-hero"), true);
  assert.equal(dashboard.includes("editorial-kicker"), true);
  assert.equal(dashboard.includes("editorial-title"), true);
  assert.equal(dashboard.includes("gold-rule"), true);
  assert.equal((dashboard.match(/className="bento-card bento-/g) || []).length >= 5, true);

  const layout = readFileSync(join(root, "app/layout.tsx"), "utf8");
  assert.equal(layout.includes('themeColor: "#F6F1E7"'), true);

  assert.equal(existsSync(join(root, "design-system/sahby/MASTER.md")), true);
  assert.equal(existsSync(join(root, "design-system/sahby/pages/dashboard.md")), true);
});
