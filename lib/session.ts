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
}

export function formatSessionCookieValue(userId: number, sessionVersion: number): string {
  const version = Number.isSafeInteger(sessionVersion) && sessionVersion > 0 ? sessionVersion : 0;
  return `${userId}:${version}`;
}

export function parseSessionCookieValue(
  payload: string | null | undefined
): SessionCookiePayload | null {
  if (!payload) return null;
  if (/^\d+$/.test(payload)) {
    const userId = Number(payload);
    return Number.isSafeInteger(userId) && userId > 0 ? { userId, version: null } : null;
  }
  const match = payload.match(/^(\d+):(\d+)$/);
  if (!match) return null;
  const userId = Number(match[1]);
  const version = Number(match[2]);
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(version)) return null;
  return { userId, version };
}

/** Legacy cookies (version null) count as version 0. */
export function sessionVersionMatches(
  cookieVersion: number | null,
  userSessionVersion: number | null | undefined
): boolean {
  const expected = Number.isSafeInteger(userSessionVersion) ? (userSessionVersion as number) : 0;
  return (cookieVersion ?? 0) === expected;
}
