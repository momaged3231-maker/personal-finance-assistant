import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

process.env.COOKIE_SIGNING_SECRET =
  process.env.COOKIE_SIGNING_SECRET || "test-signing-secret-for-unit-tests-only";

import { signValue } from "../lib/cookie-sign";
import {
  createPasswordResetToken,
  parsePasswordResetToken,
  passwordResetFingerprintMatches,
  PASSWORD_RESET_TTL_MS,
} from "../lib/password-reset";
import { maskEmailForLog } from "../lib/mailer";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const HASH_A = "scrypt$c2FsdEE=$aGFzaEE=";
const HASH_B = "scrypt$c2FsdEI=$aGFzaEI="; // after a successful reset
const EMAIL = "victim@example.com";
const NOW = 1_700_000_000_000;

test("token round-trips email and expiry", () => {
  const token = createPasswordResetToken(EMAIL, HASH_A, NOW);
  const parsed = parsePasswordResetToken(token, NOW + 1000);
  assert.ok(parsed);
  assert.equal(parsed.email, EMAIL);
  assert.equal(parsed.expiresAt, NOW + PASSWORD_RESET_TTL_MS);
});

test("token matches the password hash it was issued against", () => {
  const token = createPasswordResetToken(EMAIL, HASH_A, NOW);
  const parsed = parsePasswordResetToken(token, NOW)!;
  assert.equal(passwordResetFingerprintMatches(parsed, HASH_A), true);
});

test("single-use: after password change the same token no longer matches", () => {
  const token = createPasswordResetToken(EMAIL, HASH_A, NOW);
  const parsed = parsePasswordResetToken(token, NOW)!;
  // Simulates the state right after a successful reset (hash A -> hash B).
  assert.equal(passwordResetFingerprintMatches(parsed, HASH_B), false);
});

test("expired token is rejected", () => {
  const token = createPasswordResetToken(EMAIL, HASH_A, NOW);
  assert.equal(parsePasswordResetToken(token, NOW + PASSWORD_RESET_TTL_MS + 1), null);
});

test("tampered token is rejected", () => {
  const token = createPasswordResetToken(EMAIL, HASH_A, NOW);
  const tampered = token.slice(0, -2) + "aa";
  assert.equal(parsePasswordResetToken(tampered, NOW), null);
});

test("legacy reset tokens (pre-fix format) are rejected", () => {
  const legacy = signValue(`reset:${EMAIL}:${NOW + PASSWORD_RESET_TTL_MS}`);
  assert.equal(parsePasswordResetToken(legacy, NOW), null);
});

test("reset links/tokens are never written to logs in any environment (regression)", () => {
  for (const rel of ["lib/mailer.ts", "app/api/auth/route.ts", "lib/password-reset.ts"]) {
    const src = readFileSync(join(root, rel), "utf8");
    for (const line of src.split("\n")) {
      if (line.includes("console.")) {
        assert.equal(line.includes("resetUrl"), false, `${rel}: ${line.trim()}`);
        assert.equal(line.includes("${token"), false, `${rel}: ${line.trim()}`);
        assert.equal(line.includes("${resetUrl"), false, `${rel}: ${line.trim()}`);
        // Full email addresses must not reach logs either (mailer only).
        assert.equal(line.includes("${to}"), false, `${rel}: ${line.trim()}`);
      }
    }
  }
});

test("maskEmailForLog hides the local part beyond one character", () => {
  assert.equal(maskEmailForLog("victim@example.com"), "v***@example.com");
  assert.equal(maskEmailForLog("a@b.co"), "a***@b.co");
  assert.equal(maskEmailForLog("not-an-email"), "***");
  assert.equal(maskEmailForLog(""), "***");
});

test("auth route never returns a reset link to the caller (regression)", () => {
  const routeSrc = readFileSync(join(root, "app/api/auth/route.ts"), "utf8");
  assert.equal(routeSrc.includes("resetUrl:"), false);
  assert.equal(routeSrc.includes("createResetUrl"), false);
  const loginSrc = readFileSync(join(root, "app/login/page.tsx"), "utf8");
  assert.equal(loginSrc.includes("data.resetUrl"), false);
});
