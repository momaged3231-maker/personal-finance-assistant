/**
 * Session cookie payload format (the payload is HMAC-signed by cookie-sign):
 *
 *   new:    "<userId>:<sessionVersion>"   e.g. "42:3"
 *   legacy: "<userId>"                    e.g. "42"  (pre-versioning cookies)
 *
 * Legacy cookies are treated as version 0. The one-time DB migration starts
 * every pre-existing user at session_version 1 (see supabase_schema.sql), so
 * after migrating, ALL pre-migration cookies — including stolen ones — are
 * rejected and users log in once more. New users default to 0 and get real
 * cookies at their current version. Bumping a user's version (password
 * reset/change, block, logout) instantly kills every outstanding cookie.
 */

export interface SessionCookiePayload {
  userId: number;
  /** null for legacy numeric cookies; treat as 0 when comparing. */
  version: number | null;
  /**
   * Hex fingerprint of the device this session was issued to (optional
   * third segment). When present, requests must present the same device
   * (via x-device-id header) or they are rejected — binds stolen cookies
   * to a foreign browser context.
   */
  deviceFingerprint?: string | null;
}

export function formatSessionCookieValue(
  userId: number,
  sessionVersion: number,
  deviceFingerprint?: string | null
): string {
  const version = Number.isSafeInteger(sessionVersion) && sessionVersion > 0 ? sessionVersion : 0;
  const fp =
    typeof deviceFingerprint === "string" && /^[a-f0-9]{16}$/.test(deviceFingerprint)
      ? deviceFingerprint
      : null;
  return fp ? `${userId}:${version}:${fp}` : `${userId}:${version}`;
}

export function parseSessionCookieValue(
  payload: string | null | undefined
): SessionCookiePayload | null {
  if (!payload) return null;
  if (/^\d+$/.test(payload)) {
    const userId = Number(payload);
    return Number.isSafeInteger(userId) && userId > 0
      ? { userId, version: null, deviceFingerprint: null }
      : null;
  }
  const match = payload.match(/^(\d+):(\d+)(?::([a-f0-9]{16}))?$/);
  if (!match) return null;
  const userId = Number(match[1]);
  const version = Number(match[2]);
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(version)) return null;
  return { userId, version, deviceFingerprint: match[3] ?? null };
}

export interface ImpersonationCookiePayload {
  userId: number;
  expiresAt: number;
}

/**
 * Impersonation cookie payload format (HMAC-signed like session cookies):
 *   "imp:<targetUserId>:<expiresAtMs>"
 * Governed impersonation (Phase 3): always carries an explicit expiry.
 * Legacy bare-numeric impersonation cookies return null here (expired by
 * policy) — admins must start a fresh, reasoned, TTL-bound impersonation.
 */
export function formatImpersonationCookieValue(userId: number, expiresAtMs: number): string {
  return `imp:${userId}:${expiresAtMs}`;
}

export function parseImpersonationCookieValue(
  payload: string | null | undefined,
  nowMs: number = Date.now()
): ImpersonationCookiePayload | null {
  if (!payload) return null;
  const match = payload.match(/^imp:(\d+):(\d+)$/);
  if (!match) return null;
  const userId = Number(match[1]);
  const expiresAt = Number(match[2]);
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(expiresAt)) return null;
  if (expiresAt <= nowMs) return null;
  return { userId, expiresAt };
}

/**
 * Mobile access-token payload (HMAC-signed like cookies, PR-41 prototype):
 *   "m:<userId>:<sessionVersion>:<expUnixSec>:<deviceFp16-or-dash>"
 * Short-lived (15 min); the long-lived credential is the rotating refresh
 * token (lib/mobile-auth.ts). Expiry is checked here; session_version is
 * re-checked against the DB on every API request (lib/auth.ts), so a
 * password change/logout kills outstanding mobile tokens immediately.
 */
export function formatMobileAccessPayload(
  userId: number,
  sessionVersion: number,
  expUnixSec: number,
  deviceFingerprint?: string | null
): string {
  const version = Number.isSafeInteger(sessionVersion) && sessionVersion > 0 ? sessionVersion : 0;
  const fp =
    typeof deviceFingerprint === "string" && /^[a-f0-9]{16}$/.test(deviceFingerprint)
      ? deviceFingerprint
      : "-";
  return `m:${userId}:${version}:${expUnixSec}:${fp}`;
}

export function parseMobileAccessPayload(
  payload: string | null | undefined,
  nowUnixSec: number = Math.floor(Date.now() / 1000)
): SessionCookiePayload | null {
  if (!payload) return null;
  const match = payload.match(/^m:(\d+):(\d+):(\d+):([a-f0-9]{16}|-)$/);
  if (!match) return null;
  const userId = Number(match[1]);
  const version = Number(match[2]);
  const exp = Number(match[3]);
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(version)) return null;
  if (!Number.isSafeInteger(exp) || exp <= nowUnixSec) return null;
  return { userId, version, deviceFingerprint: match[4] === "-" ? null : match[4] };
}

/** Legacy cookies (version null) count as version 0. */
export function sessionVersionMatches(
  cookieVersion: number | null,
  userSessionVersion: number | null | undefined
): boolean {
  const expected = Number.isSafeInteger(userSessionVersion) ? (userSessionVersion as number) : 0;
  return (cookieVersion ?? 0) === expected;
}
