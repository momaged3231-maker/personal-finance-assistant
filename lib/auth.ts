import { cookies } from "next/headers";
import { requireSupabase } from "./supabase";
import { verifyValue } from "./cookie-sign";
import { parseSessionCookieValue, sessionVersionMatches, type SessionCookiePayload } from "./session";
import { evaluateUserAccess } from "./subscription";
import { UserRecord } from "./types";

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

/** The impersonation target, if an admin session cookie pair is present. */
export async function getImpersonationSession(): Promise<SessionCookiePayload | null> {
  return readCookiePayload("finance_impersonate_user_id");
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

export function getSessionVersion(user: Pick<UserRecord, "session_version"> | null | undefined): number {
  const v = user?.session_version;
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : 0;
}

/**
 * Invalidate every outstanding cookie for a user by bumping session_version.
 * Tolerates databases where the column has not been migrated yet (pre-P0.6):
 * logs a warning and continues instead of breaking the calling flow.
 */
export async function bumpSessionVersion(userId: number): Promise<number | null> {
  try {
    const client = requireSupabase();
    const current = await getUserById(userId);
    const next = getSessionVersion(current) + 1;
    const { error } = await client.from("users").update({ session_version: next }).eq("id", userId);
    if (error) throw error;
    return next;
  } catch (e) {
    console.error(
      "bumpSessionVersion failed (is users.session_version migrated?):",
      e instanceof Error ? e.message : String(e)
    );
    return null;
  }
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
  const base = await getBaseSession();
  const impersonate = await getImpersonationSession();

  if (!base) throw unauthorized();

  const baseUser = await getUserById(base.userId);
  if (!baseUser) throw unauthorized();
  // Every protected request re-validates the session version server-side, so
  // logout / password change / block / admin reset kill stolen cookies too.
  if (!sessionVersionMatches(base.version, getSessionVersion(baseUser))) throw unauthorized();

  const impersonating = Boolean(impersonate && baseUser.is_admin);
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
 * True only for a valid, non-impersonating admin session. While impersonating
 * a customer the caller intentionally loses admin powers (view-as-user).
 */
export async function isCurrentUserAdmin(): Promise<boolean> {
  const base = await getBaseSession();
  if (!base) return false;
  const impersonate = await getImpersonationSession();
  if (impersonate) return false;
  const user = await getUserById(base.userId);
  if (!user?.is_admin) return false;
  return sessionVersionMatches(base.version, getSessionVersion(user));
}

/**
 * Backwards-compatible guard kept for existing callers: now delegates to the
 * enforcing check (session version + blocked/expiry), not just cookie presence.
 */
export async function requireUser(): Promise<number> {
  return requireActiveUserId();
}
