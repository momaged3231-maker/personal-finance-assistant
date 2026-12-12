import { createHmac, timingSafeEqual } from "crypto";
import { signValue, verifyValue } from "./cookie-sign";

/**
 * Password-reset tokens.
 *
 * Format: signValue("reset2:<email>:<expiresAtMs>:<fingerprint>")
 * - The outer HMAC (cookie-sign) proves the token was issued by this server.
 * - The fingerprint is an HMAC of the user's *current* stored password hash.
 *   Password change => fingerprint mismatch => token is single-use in effect:
 *   once a reset succeeds (password changes), every outstanding reset link for
 *   that account dies immediately, including the one just consumed.
 * - Legacy "reset:<email>:<expires>" tokens are intentionally rejected:
 *   outstanding pre-fix links must not survive the deploy.
 */

export const PASSWORD_RESET_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

function signingSecret(): string {
  return process.env.COOKIE_SIGNING_SECRET || "";
}

export function passwordFingerprint(passwordHash: string | null | undefined): string {
  const secret = signingSecret();
  if (!secret) throw new Error("COOKIE_SIGNING_SECRET is not configured");
  return createHmac("sha256", secret)
    .update(`pwfp:${passwordHash || ""}`)
    .digest("hex")
    .slice(0, 32);
}

export function createPasswordResetToken(
  email: string,
  passwordHash: string | null | undefined,
  now: number = Date.now()
): string {
  const expiresAt = now + PASSWORD_RESET_TTL_MS;
  return signValue(
    `reset2:${email.trim().toLowerCase()}:${expiresAt}:${passwordFingerprint(passwordHash)}`
  );
}

export interface ParsedPasswordResetToken {
  email: string;
  expiresAt: number;
  fingerprint: string;
}

export function parsePasswordResetToken(
  token: string | undefined | null,
  now: number = Date.now()
): ParsedPasswordResetToken | null {
  if (!token || typeof token !== "string") return null;
  const raw = verifyValue(token);
  if (!raw || !raw.startsWith("reset2:")) return null;

  const parts = raw.split(":");
  if (parts.length !== 4) return null;
  const [, email, expiresRaw, fingerprint] = parts;
  const expiresAt = Number(expiresRaw);

  if (!email || !email.includes("@")) return null;
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;
  if (!/^[a-f0-9]{32}$/.test(fingerprint)) return null;

  return { email: email.toLowerCase(), expiresAt, fingerprint };
}

/** True iff the token was issued against the user's current password hash. */
export function passwordResetFingerprintMatches(
  parsed: ParsedPasswordResetToken,
  currentPasswordHash: string | null | undefined
): boolean {
  let expected: string;
  try {
    expected = passwordFingerprint(currentPasswordHash);
  } catch {
    return false;
  }
  const a = Buffer.from(parsed.fingerprint);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
