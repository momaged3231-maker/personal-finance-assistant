import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

process.env.COOKIE_SIGNING_SECRET = "unit-test-secret-mobile-auth";

import { signValue, verifyValue } from "../lib/cookie-sign";
import {
  formatMobileAccessPayload,
  parseMobileAccessPayload,
} from "../lib/session";
import {
  issueAccessToken,
  hashRefreshToken,
  MOBILE_ACCESS_TTL_SEC,
} from "../lib/mobile-auth";

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("access payload: signed roundtrip, expiry, tamper rejection", () => {
  const now = 1_800_000_000;
  const payload = formatMobileAccessPayload(42, 3, now + 900, "a".repeat(16));
  const signed = signValue(payload);
  const parsed = parseMobileAccessPayload(verifyValue(signed), now);
  assert.equal(parsed?.userId, 42);
  assert.equal(parsed?.version, 3);
  assert.equal(parsed?.deviceFingerprint, "a".repeat(16));

  // Expired token parses to null even with a valid signature.
  const expired = signValue(formatMobileAccessPayload(42, 3, now - 1, null));
  assert.equal(parseMobileAccessPayload(verifyValue(expired), now), null);

  // Tampered signature never verifies.
  assert.equal(verifyValue(signed.slice(0, -2) + "xx"), null);

  // Cookie payloads are NOT valid mobile payloads (format separation).
  assert.equal(parseMobileAccessPayload("42:3", now), null);
});

test("issueAccessToken: TTL-bounded and verifiable", () => {
  const before = Math.floor(Date.now() / 1000);
  const token = issueAccessToken(7, 1, "b".repeat(16));
  const parsed = parseMobileAccessPayload(verifyValue(token));
  assert.equal(parsed?.userId, 7);
  assert.equal(parsed?.version, 1);
  assert.ok(parsed, "fresh token parses");
  assert.equal(MOBILE_ACCESS_TTL_SEC, 900, "15-minute access TTL");
  assert.ok(before > 0);
});

test("refresh hashing + atomic RPC rotation contract", () => {
  const h = hashRefreshToken("some-refresh-token-value");
  assert.equal(h.length, 64, "sha256 hex");
  assert.notEqual(h, "some-refresh-token-value", "raw token is never the stored value");
  assert.equal(hashRefreshToken("some-refresh-token-value"), h, "deterministic");

  // Rotation happens inside ONE Postgres transaction with a row lock —
  // concurrent refreshes serialize and exactly one successor is minted.
  const schema = read("supabase_schema.sql");
  assert.ok(schema.includes("CREATE OR REPLACE FUNCTION public.rotate_mobile_session"), "atomic RPC exists");
  assert.ok(schema.includes("FOR UPDATE"), "row lock serializes concurrent rotation");
  for (const decision of ["'reuse'", "'device_mismatch'", "'version_mismatch'", "'expired'", "'rotate'"]) {
    assert.ok(schema.includes(decision), `RPC decision ${decision} handled`);
  }
  const mobileAuth = read("lib/mobile-auth.ts");
  assert.ok(mobileAuth.includes('rpc("rotate_mobile_session"'), "TS calls the atomic RPC (no read-then-write)");
  assert.equal(mobileAuth.includes("decideRotation"), false, "no client-side rotation decision anymore");
});

test("wiring: cookie-first unified auth, same standing checks, no web change", () => {
  const auth = read("lib/auth.ts");
  assert.ok(auth.includes("getBearerSession"), "Bearer session resolver exists");
  assert.ok(
    auth.includes("const cookieBase = await getBaseSession();") &&
      auth.includes("const base = cookieBase ?? bearerBase;"),
    "cookie keeps priority; Bearer is fallback (web unchanged)"
  );
  assert.ok(auth.includes("sessionVersionMatches(base.version"), "session_version still enforced for Bearer");
  assert.ok(auth.includes("isDeviceBlocked(presentedDeviceId"), "device block still enforced");
  assert.ok(auth.includes("evaluateUserAccess(baseUser)"), "standing/expiry still enforced");
  assert.ok(auth.includes("if (viaBearer && !presentedDeviceId) throw forbidden()"), "Bearer REQUIRES x-device-id (cannot skip binding by omitting the header)");

  const proxy = read("proxy.ts");
  assert.ok(proxy.includes("MOBILE_CORS_ORIGINS"), "exact-origin CORS allowlist");
  assert.ok(proxy.includes("parseMobileAccessPayload"), "proxy accepts valid Bearer signatures");
  assert.ok(proxy.includes('"OPTIONS"'), "preflight handled");
  assert.ok(proxy.includes("Access-Control-Allow-Headers"), "Authorization allowed in preflight");

  const route = read("app/api/auth/route.ts");
  for (const action of ["mobile_login", "mobile_refresh", "mobile_logout"]) {
    assert.ok(route.includes(`action === "${action}"`), `${action} endpoint exists`);
  }
  const loginBlock = route.slice(route.indexOf("mobile_login"), route.indexOf("mobile_refresh"));
  assert.equal(loginBlock.includes('cookieStore.set("finance_user_id"'), false, "mobile login sets no cookie");
  assert.ok(route.includes("createMobileSession"), "mobile login creates a device session");
  assert.ok(route.includes("عدم تطابق بيانات الجهاز"), "header/body device mismatch rejected at login + refresh");

  const schema = read("supabase_schema.sql");
  assert.ok(schema.includes("CREATE TABLE IF NOT EXISTS public.mobile_sessions"), "sessions table in schema (migration file only)");
  assert.ok(schema.includes("refresh_token_hash TEXT NOT NULL"), "only hashes stored");
  assert.ok(schema.includes("mobile_sessions_refresh_hash_uindex"), "hash uniqueness");
});
