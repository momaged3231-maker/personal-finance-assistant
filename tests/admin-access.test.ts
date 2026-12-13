import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { evaluateAdminAccess, type AdminUserLike } from "../lib/subscription";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOW = Date.parse("2026-12-12T00:00:00Z");
const GOOD = { isImpersonating: false, sessionVersionValid: true, nowMs: NOW };

const admin = (over: Partial<AdminUserLike> = {}): AdminUserLike => ({
  is_admin: true,
  plan: "lifetime",
  status: "active",
  is_blocked: 0,
  expires_at: null,
  ...over,
});

test("admin in good standing can act as admin", () => {
  assert.equal(evaluateAdminAccess(admin(), GOOD), true);
  assert.equal(evaluateAdminAccess(admin({ is_admin: 1 }), GOOD), true);
});

test("non-admins and missing users can never act as admin", () => {
  assert.equal(evaluateAdminAccess(admin({ is_admin: false }), GOOD), false);
  assert.equal(evaluateAdminAccess(admin({ is_admin: 0 }), GOOD), false);
  assert.equal(evaluateAdminAccess(null, GOOD), false);
  assert.equal(evaluateAdminAccess(undefined, GOOD), false);
});

test("blocked admin loses admin powers immediately (blocker regression)", () => {
  assert.equal(evaluateAdminAccess(admin({ is_blocked: 1 }), GOOD), false);
  assert.equal(evaluateAdminAccess(admin({ is_blocked: true }), GOOD), false);
});

test("suspended / expired-status admin loses admin powers (blocker regression)", () => {
  assert.equal(evaluateAdminAccess(admin({ status: "suspended" }), GOOD), false);
  assert.equal(evaluateAdminAccess(admin({ status: "expired" }), GOOD), false);
});

test("admin whose paid plan passed expiry loses admin powers (blocker regression)", () => {
  const past = "2026-01-01T00:00:00Z";
  assert.equal(evaluateAdminAccess(admin({ plan: "monthly", expires_at: past }), GOOD), false);
  assert.equal(evaluateAdminAccess(admin({ plan: "annual", expires_at: past }), GOOD), false);
  // Lifetime admins (the seeded super-admin shape) are not date-expired.
  assert.equal(evaluateAdminAccess(admin({ plan: "lifetime", expires_at: past }), GOOD), true);
  // Future expiry still fine.
  assert.equal(
    evaluateAdminAccess(admin({ plan: "monthly", expires_at: "2027-01-01T00:00:00Z" }), GOOD),
    true
  );
});

test("impersonating and stale-version sessions never act as admin", () => {
  assert.equal(evaluateAdminAccess(admin(), { ...GOOD, isImpersonating: true }), false);
  assert.equal(evaluateAdminAccess(admin(), { ...GOOD, sessionVersionValid: false }), false);
});

test("regression: every admin gate goes through evaluateAdminAccess", () => {
  const authLib = readFileSync(join(root, "lib/auth.ts"), "utf8");
  assert.equal(authLib.includes("evaluateAdminAccess"), true, "isCurrentUserAdmin must use the unified rule");
  assert.equal(authLib.includes("evaluateUserAccess(baseUser)"), true, "requireActiveUser must enforce account standing");

  const authRoute = readFileSync(join(root, "app/api/auth/route.ts"), "utf8");
  const impersonateIdx = authRoute.indexOf('action === "impersonate"');
  assert.ok(impersonateIdx >= 0);
  const impersonateBlock = authRoute.slice(impersonateIdx, impersonateIdx + 3400);
  assert.equal(impersonateBlock.includes("evaluatePlatformAccess"), true, "impersonate must enforce the platform-role rule (super/support)");
  assert.equal(impersonateBlock.includes("impersonation_start"), true, "impersonation start must be audited");
});
