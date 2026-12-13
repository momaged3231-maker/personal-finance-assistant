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

export const SUBSCRIPTION_PLANS: readonly SubscriptionPlan[] = ["free", "monthly", "semi-annual", "annual", "lifetime"];
export type SubscriptionStatus = "active" | "pending" | "expired" | "suspended";
export const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = ["active", "pending", "expired", "suspended"];
/** Maximum duration (days) for a quick-grant subscription (~10 years). */
export const MAX_GRANT_DAYS = 3650;

export interface ValidatedSubscriptionInput {
  plan: SubscriptionPlan;
  status: SubscriptionStatus;
  /** Normalized ISO expiry, or null (always null for free/lifetime). */
  expiresAtIso: string | null;
  grantDays?: number;
}

/**
 * Strict subscription input validation (F12), shared by API routes.
 * - plan/status must be in the explicit allowlists (DB CHECKs remain as backstop)
 * - grantDays, when present, must be an integer in 1..MAX_GRANT_DAYS
 * - expiresAt, when present, must parse as a valid date; it is normalized to
 *   null for free/lifetime plans (those never expire by date — see
 *   evaluateUserAccess), and to canonical ISO otherwise.
 * Throws RangeError with an Arabic message on any violation.
 */
export function validateSubscriptionInput(args: {
  plan: unknown;
  status: unknown;
  expiresAtIso?: unknown;
  grantDays?: unknown;
}): ValidatedSubscriptionInput {
  if (typeof args.plan !== "string" || !(SUBSCRIPTION_PLANS as readonly string[]).includes(args.plan)) {
    throw new RangeError(`خطة اشتراك غير صالحة: ${String(args.plan)}`);
  }
  if (typeof args.status !== "string" || !(SUBSCRIPTION_STATUSES as readonly string[]).includes(args.status)) {
    throw new RangeError(`حالة اشتراك غير صالحة: ${String(args.status)}`);
  }
  const plan = args.plan as SubscriptionPlan;
  const status = args.status as SubscriptionStatus;

  let grantDays: number | undefined;
  if (args.grantDays !== undefined && args.grantDays !== null && args.grantDays !== "") {
    const n = Number(args.grantDays);
    if (!Number.isInteger(n) || n < 1 || n > MAX_GRANT_DAYS) {
      throw new RangeError(`مدة المنحة يجب أن تكون عدداً صحيحاً بين 1 و ${MAX_GRANT_DAYS} يوم`);
    }
    grantDays = n;
  }

  let expiresAtIso: string | null = null;
  if (plan !== "free" && plan !== "lifetime") {
    const hasExpiry = args.expiresAtIso !== undefined && args.expiresAtIso !== null && args.expiresAtIso !== "";
    if (hasExpiry) {
      const t = Date.parse(String(args.expiresAtIso));
      if (!Number.isFinite(t)) throw new RangeError("تاريخ انتهاء الاشتراك غير صالح");
      expiresAtIso = new Date(t).toISOString();
    }
    // Active paid subscriptions MUST carry a future expiry (F12 closure):
    // an active monthly plan without expiry would silently never expire.
    // Non-active statuses (pending/expired/suspended) may omit it. A
    // grantDays value satisfies the requirement because the caller derives
    // the expiry from it (quick-grant flow).
    if (status === "active" && grantDays === undefined) {
      if (!expiresAtIso) {
        throw new RangeError("الاشتراك المدفوع النشط يتطلب تاريخ انتهاء صالحاً");
      }
      if (Date.parse(expiresAtIso) <= Date.now()) {
        throw new RangeError("تاريخ انتهاء الاشتراك النشط يجب أن يكون في المستقبل");
      }
    }
  }
  return { plan, status, expiresAtIso, grantDays };
}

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
  platform_role?: string | null;
}

export const PLATFORM_ROLES = ["super_admin", "support_admin", "billing_admin", "readonly_admin"] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export type PlatformAction =
  | "admin_read"
  | "subscription_update"
  | "block_user"
  | "device_block"
  | "reset_password"
  | "platform_role_set"
  | "system_setting"
  | "impersonate"
  | "audit_read"
  | "ping_live";

/**
 * Role → permitted platform actions. Roles are ORTHOGONAL to tenant
 * subscription plans: a paying customer holds no platform role, and a
 * platform role grants nothing inside any tenant's own data (except via
 * governed impersonation). Legacy `is_admin = true` maps to super_admin
 * for backward compatibility until rows are migrated to platform_role.
 */
export const PLATFORM_ACTION_ROLES: Record<PlatformAction, PlatformRole[]> = {
  admin_read: ["super_admin", "support_admin", "billing_admin", "readonly_admin"],
  subscription_update: ["super_admin", "billing_admin"],
  block_user: ["super_admin", "support_admin"],
  device_block: ["super_admin", "support_admin"],
  reset_password: ["super_admin"],
  platform_role_set: ["super_admin"],
  system_setting: ["super_admin"],
  impersonate: ["super_admin", "support_admin"],
  audit_read: ["super_admin", "readonly_admin"],
  ping_live: ["super_admin", "support_admin", "billing_admin"],
};

export function resolvePlatformRole(user: AdminUserLike | null | undefined): PlatformRole | null {
  if (!user) return null;
  if (user.platform_role && (PLATFORM_ROLES as readonly string[]).includes(user.platform_role)) {
    return user.platform_role as PlatformRole;
  }
  if (user.is_admin === true || user.is_admin === 1) return "super_admin";
  return null;
}

export function hasAdminPrivilege(user: AdminUserLike | null | undefined): boolean {
  return resolvePlatformRole(user) !== null;
}

/**
 * Full platform-action gate: admin standing (evaluateAdminAccess) AND the
 * resolved platform role must be allowed for the action. Pure — injectable
 * clock for tests.
 */
export function evaluatePlatformAccess(
  user: AdminUserLike | null | undefined,
  action: PlatformAction,
  opts: { isImpersonating: boolean; sessionVersionValid: boolean; nowMs?: number }
): boolean {
  if (!evaluateAdminAccess(user, opts)) return false;
  const role = resolvePlatformRole(user);
  return role !== null && PLATFORM_ACTION_ROLES[action].includes(role);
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
  if (!hasAdminPrivilege(user)) return false;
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
