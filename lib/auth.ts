import { cookies, headers } from "next/headers";
import { createHash } from "crypto";
import { requireSupabase } from "./supabase";
import { verifyValue } from "./cookie-sign";
import {
  parseImpersonationCookieValue,
  parseMobileAccessPayload,
  parseSessionCookieValue,
  sessionVersionMatches,
  type ImpersonationCookiePayload,
  type SessionCookiePayload,
} from "./session";
import {
  evaluateAdminAccess,
  evaluatePlatformAccess,
  evaluateUserAccess,
  resolvePlatformRole,
  type PlatformAction,
  type PlatformRole,
} from "./subscription";
import { getSessionVersion } from "./user-session";
import { UserRecord } from "./types";

export { getSessionVersion, bumpSessionVersion } from "./user-session";

export const DEFAULT_USER_ID = 1;

/**
 * Identity vs authorization, deliberately split:
 *
 * - `getActiveUserId()` — cheap, cookie-only identity for pages/UI routing
 *   (impersonation cookie wins). NO database access, NO entitlement checks.
 *   Never use it alone to authorize data access.
 * - `requireActiveUser()` / `requireActiveUserId()` — for API routes. Loads
 *   the user from Postgres and enforces, on every request:
 *     1. session version matches the cookie (logout / password change /
 *        block / admin reset invalidate all outstanding cookies),
 *     2. account not blocked, not suspended/expired, subscription not past
 *        its expiry date (see lib/subscription.ts),
 *     3. impersonation is honored only while the *base* session belongs to a
 *        still-valid admin session.
 *   Throws a Web `Response` (401/403) that route handlers can return directly.
 */

async function readCookiePayload(name: string): Promise<SessionCookiePayload | null> {
  try {
    const cookieStore = await cookies();
    return parseSessionCookieValue(verifyValue(cookieStore.get(name)?.value));
  } catch {
    // Outside request context.
    return null;
  }
}

/** The real logged-in session (ignores impersonation). */
export async function getBaseSession(): Promise<SessionCookiePayload | null> {
  return readCookiePayload("finance_user_id");
}

/**
 * Mobile Bearer session (PR-41 prototype): verifies the HMAC signature and
 * expiry of an `Authorization: Bearer …` mobile access token. Cookie
 * sessions keep priority in requireActiveUser — web behavior is unchanged.
 * All downstream checks (session_version, device block, standing) apply
 * identically because the payload maps onto SessionCookiePayload.
 */
export async function getBearerSession(): Promise<SessionCookiePayload | null> {
  try {
    const header = (await headers()).get("authorization") || "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    return parseMobileAccessPayload(verifyValue(match[1].trim()));
  } catch {
    return null;
  }
}

/**
 * True when this device id is on the admin blocklist (Phase 3.1/F8).
 * FAIL-CLOSED: a database error during the check THROWS rather than
 * returning false — callers must not silently admit an unchecked device.
 */
export async function isDeviceBlocked(deviceId: string | null | undefined): Promise<boolean> {
  if (!deviceId) return false;
  const { data, error } = await requireSupabase()
    .from("blocked_devices")
    .select("device_id")
    .eq("device_id", deviceId)
    .maybeSingle();
  if (error) throw new Error(`device block check unavailable: ${error.message}`);
  return Boolean(data);
}

/** Stable short fingerprint of a device id for session binding (never the raw id). */
export function deviceFingerprint(deviceId: string): string {
  return createHash("sha256").update(deviceId).digest("hex").slice(0, 16);
}

/** Device id presented by the current request (offline layer injects x-device-id). */
export async function getPresentedDeviceId(): Promise<string | null> {
  try {
    const v = (await headers()).get("x-device-id");
    return v && v.trim() ? v.trim().slice(0, 128) : null;
  } catch {
    return null;
  }
}

/** Persist the browser device id on the user row at login/register (best-effort). */
export async function persistUserDeviceId(userId: number, deviceId: unknown): Promise<void> {
  if (typeof deviceId !== "string" || !deviceId.trim()) return;
  await requireSupabase()
    .from("users")
    .update({ device_id: deviceId.trim().slice(0, 128) })
    .eq("id", userId);
}

/**
 * The active impersonation target (governed: `imp:<id>:<expiresAt>` payload,
 * already expiry-checked). Legacy bare impersonation cookies parse to null —
 * governed impersonations must be started fresh with reason + TTL.
 */
export async function getImpersonationSession(): Promise<ImpersonationCookiePayload | null> {
  try {
    const cookieStore = await cookies();
    return parseImpersonationCookieValue(verifyValue(cookieStore.get("finance_impersonate_user_id")?.value));
  } catch {
    return null;
  }
}

/**
 * Cookie-only effective user id (impersonation wins). For UI routing only —
 * API routes must use requireActiveUserId() instead.
 */
export async function getActiveUserId(): Promise<number | null> {
  const impersonate = await getImpersonationSession();
  if (impersonate) return impersonate.userId;
  const base = await getBaseSession();
  return base?.userId ?? null;
}

/** Fetch a user by ID from Supabase */
export async function getUserById(id: number): Promise<UserRecord | null> {
  const client = requireSupabase();
  const { data, error } = await client.from("users").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return (data as UserRecord) || null;
}

/** Fetch a user by Email */
export async function getUserByEmail(email: string): Promise<UserRecord | null> {
  const cleanEmail = email.trim().toLowerCase();
  const client = requireSupabase();
  const { data, error } = await client.from("users").select("*").eq("email", cleanEmail).maybeSingle();
  if (error) throw error;
  return (data as UserRecord) || null;
}

export interface ActiveUserContext {
  /** Effective user id (impersonation target when impersonating). */
  userId: number;
  user: UserRecord;
  isImpersonating: boolean;
  /** Base (real) session user id, null when not impersonating. */
  baseUserId: number | null;
}

function unauthorized(): Response {
  return new Response(
    JSON.stringify({ error: "غير مصرح - يرجى تسجيل الدخول أولاً", unauthenticated: true }),
    { status: 401, headers: { "Content-Type": "application/json" } }
  );
}

function forbidden(): Response {
  return new Response(
    JSON.stringify({ error: "الحساب غير مفعّل حالياً — تواصل مع الإدارة أو جدّد اشتراكك", unauthenticated: true }),
    { status: 403, headers: { "Content-Type": "application/json" } }
  );
}

export async function requireActiveUser(): Promise<ActiveUserContext> {
  // Web cookie first (unchanged); mobile Bearer as fallback (PR-41).
  const cookieBase = await getBaseSession();
  const bearerBase = cookieBase ? null : await getBearerSession();
  const base = cookieBase ?? bearerBase;
  const viaBearer = !cookieBase && !!bearerBase;
  const impersonate = await getImpersonationSession();

  if (!base) throw unauthorized();

  const baseUser = await getUserById(base.userId);
  if (!baseUser) throw unauthorized();
  // Every protected request re-validates the session version server-side, so
  // logout / password change / block / admin reset kill stolen cookies too.
  if (!sessionVersionMatches(base.version, getSessionVersion(baseUser))) throw unauthorized();
  // Device block enforcement (F8): a blocked device loses access immediately,
  // even with an otherwise-valid session — checked on every protected request.
  // Fail-closed: isDeviceBlocked throws on DB error (propagates as 500, never a pass).
  const presentedDeviceId = await getPresentedDeviceId();
  // Bearer sessions are device-bound by contract (PR-41 review): a mobile
  // request without x-device-id is refused outright — fingerprint binding
  // must never be skippable by simply omitting the header. Web cookies
  // keep their existing presented-or-stored-device semantics.
  if (viaBearer && !presentedDeviceId) throw forbidden();
  if (await isDeviceBlocked(presentedDeviceId || baseUser.device_id)) throw forbidden();
  // Session-device binding: if this cookie was issued bound to a device
  // fingerprint, requests presenting a DIFFERENT device are rejected (a
  // stolen cookie replayed from another browser profile does not work).
  // Requests with no presented device (non-browser clients) fall back to the
  // stored-device blocklist check above.
  if (base.deviceFingerprint && presentedDeviceId) {
    if (deviceFingerprint(presentedDeviceId) !== base.deviceFingerprint) throw forbidden();
  }

  const baseRole = resolvePlatformRole(baseUser);
  const impersonating = Boolean(
    impersonate && (baseRole === "super_admin" || baseRole === "support_admin")
  );
  if (impersonating) {
    // The admin's own account must still be in good standing.
    if (!evaluateUserAccess(baseUser).allowed) throw forbidden();
    const target = await getUserById(impersonate!.userId);
    if (!target) throw unauthorized();
    // Support impersonation intentionally bypasses the target's own
    // blocked/expiry state (admins inspect broken accounts to fix them);
    // the base admin session above is fully enforced.
    return { userId: target.id, user: target, isImpersonating: true, baseUserId: baseUser.id };
  }

  if (!evaluateUserAccess(baseUser).allowed) throw forbidden();
  return { userId: baseUser.id, user: baseUser, isImpersonating: false, baseUserId: null };
}

export async function requireActiveUserId(): Promise<number> {
  return (await requireActiveUser()).userId;
}

/**
 * True only for a valid, non-impersonating admin session in good standing.
 * While impersonating a customer the caller intentionally loses admin
 * powers (view-as-user). Blocked/suspended/expired admins — and admins
 * whose paid plan passed its expiry date — lose admin access immediately
 * (evaluateAdminAccess is the single rule used by every admin gate).
 */
export async function isCurrentUserAdmin(): Promise<boolean> {
  const base = await getBaseSession();
  if (!base) return false;
  const impersonate = await getImpersonationSession();
  const user = await getUserById(base.userId);
  return evaluateAdminAccess(user, {
    isImpersonating: Boolean(impersonate),
    sessionVersionValid: sessionVersionMatches(base.version, getSessionVersion(user)),
  });
}

function platformForbidden(): Response {
  return new Response(
    JSON.stringify({ error: "صلاحيات المنصة غير كافية لهذا الإجراء", unauthenticated: true }),
    { status: 403, headers: { "Content-Type": "application/json" } }
  );
}

/**
 * Platform-role gate for Super Admin operations (Phase 3). Enforces, server
 * side on every call: valid base session (version match), not impersonating,
 * account in good standing, and the resolved platform role allowed for the
 * action (see PLATFORM_ACTION_ROLES). Throws Web Response 401/403.
 */
export async function requirePlatformAccess(
  action: PlatformAction
): Promise<{ userId: number; role: PlatformRole }> {
  const base = await getBaseSession();
  if (!base) throw unauthorized();
  const impersonate = await getImpersonationSession();
  const user = await getUserById(base.userId);
  if (!user) throw unauthorized();
  const allowed = evaluatePlatformAccess(user, action, {
    isImpersonating: Boolean(impersonate),
    sessionVersionValid: sessionVersionMatches(base.version, getSessionVersion(user)),
  });
  if (!allowed) throw platformForbidden();
  return { userId: user.id, role: resolvePlatformRole(user) as PlatformRole };
}

/**
 * Backwards-compatible guard kept for existing callers: now delegates to the
 * enforcing check (session version + blocked/expiry), not just cookie presence.
 */
export async function requireUser(): Promise<number> {
  return requireActiveUserId();
}
