/**
 * Pure subscription/entitlement evaluation (no I/O — unit-testable).
 *
 * Rules:
 * - Blocked users (`is_blocked`) never pass.
 * - `suspended` / `expired` account status never passes.
 * - `pending` still passes: it means "awaiting payment confirmation", so the
 *   user gets free-tier access only (see isPaidPlanActive) until an admin
 *   activates a paid plan. It must not lock people out of their own data.
 * - Expiry dates apply only to paid, non-lifetime plans. `free` never expires
 *   by date; `lifetime` never expires.
 */

export type SubscriptionPlan = "free" | "monthly" | "semi-annual" | "annual" | "lifetime";

export interface EntitlementUser {
  plan?: string | null;
  status?: string | null;
  is_blocked?: number | boolean | null;
  expires_at?: string | null;
}

export type AccessDenialReason = "blocked" | "suspended" | "expired" | "subscription_expired";

export interface AccessEvaluation {
  allowed: boolean;
  reason?: AccessDenialReason;
}

const PAID_EXPIRING_PLANS = new Set(["monthly", "semi-annual", "annual"]);

export function isPaidPlanName(plan: string | null | undefined): boolean {
  return plan === "lifetime" || PAID_EXPIRING_PLANS.has(plan || "");
}

function isPastExpiry(expiresAt: string | null | undefined, nowMs: number): boolean {
  if (!expiresAt) return false;
  const t = Date.parse(expiresAt);
  return Number.isFinite(t) && t <= nowMs;
}

export function evaluateUserAccess(
  user: EntitlementUser,
  nowMs: number = Date.now()
): AccessEvaluation {
  if (user.is_blocked === 1 || user.is_blocked === true) {
    return { allowed: false, reason: "blocked" };
  }
  if (user.status === "suspended") return { allowed: false, reason: "suspended" };
  if (user.status === "expired") return { allowed: false, reason: "expired" };
  if (PAID_EXPIRING_PLANS.has(user.plan || "") && isPastExpiry(user.expires_at, nowMs)) {
    return { allowed: false, reason: "subscription_expired" };
  }
  return { allowed: true };
}

/**
 * True only when a paid plan is fully active right now. Anything else
 * (free, pending payment, expired date, suspended) falls back to free tier.
 * Used for AI daily limits.
 */
export interface AiDailyAllowance {
  allowed: boolean;
  /** Free-tier daily limit, or null when a paid plan makes it inapplicable. */
  limit: number | null;
}

/**
 * Daily AI allowance: paid-active users are unlimited; everyone else
 * (free / pending / expired) is capped at the admin-configured free limit.
 */
export function evaluateAiDailyAllowance(args: {
  paidActive: boolean;
  usedToday: number;
  freeLimit: number;
}): AiDailyAllowance {
  if (args.paidActive) return { allowed: true, limit: null };
  const limit = Number.isFinite(args.freeLimit) ? Math.max(0, Math.floor(args.freeLimit)) : 15;
  const used = Number.isFinite(args.usedToday) ? Math.max(0, Math.floor(args.usedToday)) : 0;
  return { allowed: used < limit, limit };
}

export interface AdminUserLike extends EntitlementUser {
  is_admin?: boolean | number | null;
}

/**
 * Single source of truth for "may this session act as admin right now".
 * An admin account in bad standing (blocked / suspended / expired /
 * subscription past expiry) loses admin powers immediately, exactly like
 * regular access — there is no admin bypass around account standing.
 * Impersonating sessions never act as admin (view-as-user), and stale
 * session versions never act at all. `nowMs` is injectable for tests.
 */
export function evaluateAdminAccess(
  user: AdminUserLike | null | undefined,
  opts: { isImpersonating: boolean; sessionVersionValid: boolean; nowMs?: number }
): boolean {
  if (!user) return false;
  if (!(user.is_admin === true || user.is_admin === 1)) return false;
  if (opts.isImpersonating) return false;
  if (!opts.sessionVersionValid) return false;
  return evaluateUserAccess(user, opts.nowMs).allowed;
}

export function isPaidPlanActive(user: EntitlementUser, nowMs: number = Date.now()): boolean {
  if (user.status !== "active") return false;
  if (user.is_blocked === 1 || user.is_blocked === true) return false;
  if (user.plan === "lifetime") return true;
  if (!PAID_EXPIRING_PLANS.has(user.plan || "")) return false;
  return !isPastExpiry(user.expires_at, nowMs);
}
