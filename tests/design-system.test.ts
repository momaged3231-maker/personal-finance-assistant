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
  assert.equal(dashboard.includes('<Card as="header" className="bento-hero'), true, "hero is the ui Card");
  assert.equal(dashboard.includes("editorial-kicker"), true);
  assert.equal(dashboard.includes("editorial-title"), true);
  assert.equal(dashboard.includes("gold-rule"), true);
  assert.equal((dashboard.match(/className="bento-card bento-/g) || []).length >= 5, true);
  assert.equal(
    dashboard.includes('bento-card bento-wide sticky top-2'),
    true,
    "sticky quick-actions section spans the whole bento grid — a single 1/12 column squashes it vertically"
  );

  const layout = readFileSync(join(root, "app/layout.tsx"), "utf8");
  assert.equal(layout.includes('themeColor: "#F6F1E7"'), true);

  assert.equal(existsSync(join(root, "design-system/sahby/MASTER.md")), true);
  assert.equal(existsSync(join(root, "design-system/sahby/pages/dashboard.md")), true);
});

test("responsive: mobile bottom bar uses 5 primary tabs + more menu; quick actions fit 375px", () => {
  const nav = readFileSync(join(root, "components/Navbar.tsx"), "utf8");
  assert.equal(nav.includes('moreOpen'), true, "more-menu state exists");
  assert.equal(nav.includes('aria-expanded={moreOpen}'), true, "menu button announces state");
  assert.equal(nav.includes('min-h-[44px]'), true, "touch targets >=44px");
  assert.equal(
    nav.includes('["/", "/day", "/debts", "/goals"].includes(item.href)'),
    true,
    "four primary tabs + assistant + more = six comfortable targets"
  );
  assert.equal(nav.includes("المزيد"), true);

  const actions = readFileSync(join(root, "components/dashboard/QuickActions.tsx"), "utf8");
  assert.equal(actions.includes("min-h-[48px]"), true);
  assert.equal(actions.includes("whitespace-nowrap"), true, "labels cannot wrap/stick together");
  assert.equal(actions.includes("sm:flex-row"), true, "smart-parser bar stacks on mobile");
});

test("responsive: smart-parser and assistant teaser stretch on mobile (no vertical text wrap)", () => {
  const quick = readFileSync(join(root, "components/dashboard/QuickActions.tsx"), "utf8");
  assert.equal(quick.includes("items-stretch sm:items-center"), true, "no items-start collapse on mobile");
  assert.equal(quick.includes("w-full sm:w-auto sm:flex-1"), true, "text span fills mobile width");
  assert.equal(quick.includes("whitespace-nowrap"), true, "badge stays on one line");

  const teaser = readFileSync(join(root, "components/dashboard/AssistantTeaser.tsx"), "utf8");
  assert.equal(teaser.includes("items-stretch sm:items-center"), true);
  assert.equal(teaser.includes("min-w-0 flex-1"), true);

  const css = readFileSync(join(root, "app/globals.css"), "utf8");
  assert.equal(css.includes(".glass-card,"), true, "legacy card classes are now defined");
  assert.equal(css.includes(".glass-panel"), true);
});

test("phase 1: three-layer tokens, ui primitives, lint gate, route skeletons, cache wiring", () => {
  const css = readFileSync(join(root, "app/globals.css"), "utf8");
  for (const token of [
    "--sahby-green-700",
    "--color-surface",
    "--color-brand",
    "--btn-primary-bg",
    "--card-bg",
    "--input-bg",
  ]) {
    assert.equal(css.includes(token), true, token);
  }
  const tokens = JSON.parse(readFileSync(join(root, "design-system/sahby/tokens.json"), "utf8")) as {
    sahby?: { color?: unknown; semantic?: unknown; component?: unknown };
  };
  assert.equal(Boolean(tokens.sahby?.color), true, "DTCG primitive layer");
  assert.equal(Boolean(tokens.sahby?.semantic), true, "DTCG semantic layer");
  assert.equal(Boolean(tokens.sahby?.component), true, "DTCG component layer");

  for (const rel of [
    "components/ui/Button.tsx",
    "components/ui/Card.tsx",
    "components/ui/Input.tsx",
    "components/ui/Select.tsx",
    "components/ui/Badge.tsx",
    "components/RouteSkeleton.tsx",
    "scripts/check-token-bypass.mjs",
  ]) {
    assert.equal(existsSync(join(root, rel)), true, rel);
  }
  const button = readFileSync(join(root, "components/ui/Button.tsx"), "utf8");
  assert.equal(button.includes("focus-visible:ring-2"), true, "visible focus spec");
  assert.equal(button.includes("min-h-[44px]"), true, "44px touch target spec");

  for (const rel of [
    "app/day/loading.tsx",
    "app/debts/loading.tsx",
    "app/goals/loading.tsx",
    "app/bills/loading.tsx",
    "app/analytics/loading.tsx",
    "app/settings/loading.tsx",
    "app/assistant/loading.tsx",
    "app/super-admin/loading.tsx",
  ]) {
    assert.equal(existsSync(join(root, rel)), true, rel + " instant skeleton");
  }

  const debts = readFileSync(join(root, "lib/hooks/useDebtsData.ts"), "utf8");
  assert.equal(debts.includes('getCached<DebtsPayload>("debts-view"'), true);
  const goals = readFileSync(join(root, "app/goals/page.tsx"), "utf8");
  assert.equal(goals.includes('getCached<{ goals?: SavingsGoalItem[] }>("goals-view"'), true);
  const analytics = readFileSync(join(root, "app/analytics/page.tsx"), "utf8");
  assert.equal(analytics.includes('getCached<AnalyticsData>("analytics-view"'), true);
  const bills = readFileSync(join(root, "components/dashboard/BillsManager.tsx"), "utf8");
  assert.equal((bills.match(/bills-view/g) || []).length >= 4, true);
});

test("phase 3+: dark theme flips primitives; dashboard shows top expense categories", () => {
  const css = readFileSync(join(root, "app/globals.css"), "utf8");
  assert.equal(css.includes(':root[data-theme="dark"]'), true, "dark token layer exists");
  assert.equal(css.includes("--sahby-paper-100: #0D1F17"), true, "dark paper primitive");
  assert.equal(css.includes("--sahby-ink-900: #F2ECDC"), true, "ink flips to ivory");

  const layout = readFileSync(join(root, "app/layout.tsx"), "utf8");
  assert.equal(layout.includes("sahby-theme"), true, "persisted theme applied before paint");

  const nav = readFileSync(join(root, "components/Navbar.tsx"), "utf8");
  assert.equal(nav.includes("toggleTheme"), true);
  assert.equal(nav.includes('aria-label={isDark ? "التبديل للوضع الفاتح" : "التبديل للوضع الليلي"}'), true);

  const dashboard = readFileSync(join(root, "app/_home/dashboard.tsx"), "utf8");
  assert.equal(dashboard.includes("أكبر تصنيف مصاريف الشهر ده"), true);
  assert.equal(dashboard.includes("data.topCategories"), true);

  const route = readFileSync(join(root, "app/api/finance/route.ts"), "utf8");
  assert.equal(route.includes("topCategories: categoryBreakdown"), true, "server computes top categories");
});

test("design system: super-admin stats use bento cards; landing uses warm palette", () => {
  const superAdmin = readFileSync(join(root, "app/super-admin/page.tsx"), "utf8");
  assert.equal((superAdmin.match(/<Card[ >]/g) || []).length >= 3, true, "stats grid + two summary panels via ui Card");
  const css = readFileSync(join(root, "app/globals.css"), "utf8");
  for (const sel of [".lp-bg", ".lp-card", ".lp-title", ".lp-btn-primary", ".lp-bubble-user"]) {
    assert.equal(css.includes(sel), true, sel);
  }
});
