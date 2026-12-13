import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  formatSessionCookieValue,
  parseSessionCookieValue,
  sessionVersionMatches,
} from "../lib/session";
import { evaluateUserAccess, isPaidPlanActive } from "../lib/subscription";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOW = Date.parse("2026-12-12T00:00:00Z");

test("session cookie format round-trips id and version", () => {
  assert.equal(formatSessionCookieValue(42, 3), "42:3");
  assert.deepEqual(parseSessionCookieValue("42:3"), { userId: 42, version: 3, deviceFingerprint: null });
  assert.equal(formatSessionCookieValue(7, 0), "7:0");
});

test("legacy numeric cookies parse as version null (=0)", () => {
  assert.deepEqual(parseSessionCookieValue("42"), { userId: 42, version: null, deviceFingerprint: null });
  assert.equal(sessionVersionMatches(null, 0), true);
  assert.equal(sessionVersionMatches(null, undefined), true);
});

test("post-migration legacy v0 cookies are REJECTED (existing users start at version 1)", () => {
  // supabase_schema.sql one-time migration sets existing users to 1:
  assert.equal(sessionVersionMatches(null, 1), false); // stolen pre-migration cookie dies
  assert.equal(sessionVersionMatches(0, 1), false);
  assert.equal(sessionVersionMatches(1, 1), true); // fresh login cookie at v1 accepted
  // New users default to 0 in DB and are issued v0 cookies:
  assert.equal(sessionVersionMatches(0, 0), true);
});

test("device-bound session format: fingerprint segment round-trips and validates", () => {
  const fp = "0123456789abcdef";
  assert.equal(formatSessionCookieValue(42, 3, fp), `42:3:${fp}`);
  assert.deepEqual(parseSessionCookieValue(`42:3:${fp}`), { userId: 42, version: 3, deviceFingerprint: fp });
  // Invalid fingerprints are dropped at issuance, never emitted:
  assert.equal(formatSessionCookieValue(42, 3, "NOT-HEX!"), "42:3");
  assert.equal(formatSessionCookieValue(42, 3, null), "42:3");
  assert.equal(parseSessionCookieValue("42:3:XYZ"), null);
  assert.equal(parseSessionCookieValue("42:3:0123"), null, "short fingerprint rejected");
});

test("bumped version invalidates every earlier cookie", () => {
  assert.equal(sessionVersionMatches(0, 1), false);
  assert.equal(sessionVersionMatches(2, 3), false);
  assert.equal(sessionVersionMatches(3, 3), true);
});

test("malformed cookie payloads are rejected", () => {
  for (const bad of ["", "abc", "0", "-1", "1:", ":1", "1:2:3", "1.5", " 1"]) {
    assert.equal(parseSessionCookieValue(bad), null, JSON.stringify(bad));
  }
  assert.equal(parseSessionCookieValue(null), null);
  assert.equal(parseSessionCookieValue(undefined), null);
});

test("access: blocked / suspended / expired always denied", () => {
  assert.equal(evaluateUserAccess({ plan: "lifetime", status: "active", is_blocked: 1 }, NOW).allowed, false);
  assert.equal(evaluateUserAccess({ plan: "monthly", status: "suspended" }, NOW).reason, "suspended");
  assert.equal(evaluateUserAccess({ plan: "monthly", status: "expired" }, NOW).reason, "expired");
});

test("access: paid plan past expires_at is denied; lifetime and free are not date-expired", () => {
  const past = "2026-01-01T00:00:00Z";
  assert.equal(evaluateUserAccess({ plan: "monthly", status: "active", expires_at: past }, NOW).reason, "subscription_expired");
  assert.equal(evaluateUserAccess({ plan: "annual", status: "active", expires_at: past }, NOW).reason, "subscription_expired");
  assert.equal(evaluateUserAccess({ plan: "lifetime", status: "active", expires_at: past }, NOW).allowed, true);
  assert.equal(evaluateUserAccess({ plan: "free", status: "active", expires_at: past }, NOW).allowed, true);
  assert.equal(evaluateUserAccess({ plan: "monthly", status: "active", expires_at: "2027-01-01T00:00:00Z" }, NOW).allowed, true);
});

test("access: pending (awaiting payment) keeps free-tier access", () => {
  assert.equal(evaluateUserAccess({ plan: "monthly", status: "pending", expires_at: null }, NOW).allowed, true);
});

test("isPaidPlanActive drives free-tier fallbacks (AI limits)", () => {
  assert.equal(isPaidPlanActive({ plan: "monthly", status: "active", expires_at: "2027-01-01T00:00:00Z" }, NOW), true);
  assert.equal(isPaidPlanActive({ plan: "lifetime", status: "active" }, NOW), true);
  assert.equal(isPaidPlanActive({ plan: "monthly", status: "active", expires_at: "2026-01-01T00:00:00Z" }, NOW), false);
  assert.equal(isPaidPlanActive({ plan: "annual", status: "pending" }, NOW), false);
  assert.equal(isPaidPlanActive({ plan: "free", status: "active" }, NOW), false);
});

test("regression: protected API routes enforce requireActiveUserId, not cookie presence", () => {
  for (const route of [
    "app/api/finance/route.ts",
    "app/api/bills/route.ts",
    "app/api/assistant/route.ts",
    "app/api/assistant/scan/route.ts",
    "app/api/personal/route.ts",
    "app/api/push/subscribe/route.ts",
  ]) {
    const src = readFileSync(join(root, route), "utf8");
    assert.equal(src.includes("requireActiveUserId"), true, route);
    assert.equal(src.includes("getActiveUserId"), false, route);
  }
});
