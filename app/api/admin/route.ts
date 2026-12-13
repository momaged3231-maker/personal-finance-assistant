import { NextRequest, NextResponse } from "next/server";
import { requirePlatformAccess } from "@/lib/auth";
import {
  getAdminUsers,
  getBlockedDevices,
  getLiveVisitors,
  recordLiveVisitor,
  getSystemSettings,
  getSettings,
} from "@/lib/finance";
import { AI_PROVIDERS } from "@/lib/providers";
import {
  adminResetPassword,
  adminSetBlocked,
  adminSetPlatformRole,
  adminUpdateSubscription,
  adminUpdateSystemSetting,
  getAuditLog,
  PlatformAccessDeniedError,
  shapeAdminPayload,
  adminBlockDevice,
  adminUnblockDevice,
  redactSystemSettingsForClient,
  resolveStoredProviderKey,
  parseFallbackChainServer,
  upsertFallbackEntry,
  removeFallbackEntry,
  sanitizeFallbackChainForClient,
} from "@/lib/platform";
import { hashPassword } from "@/lib/password";
import { validateSubscriptionInput, type PlatformAction } from "@/lib/subscription";

/**
 * Platform administration API (Phase 3).
 * Every action is gated by platform ROLE (super/support/billing/readonly),
 * sensitive mutations run through atomic Postgres RPCs that write the audit
 * row in the same transaction, and every mutating action requires a reason.
 */

const ACTION_PLATFORM: Record<string, PlatformAction> = {
  update_subscription: "subscription_update",
  quick_grant_plan: "subscription_update",
  reset_password: "reset_password",
  toggle_admin: "platform_role_set",
  set_platform_role: "platform_role_set",
  toggle_block_user: "block_user",
  block_device: "device_block",
  unblock_device: "device_block",
  update_system_setting: "system_setting",
  ai_fallback_upsert: "system_setting",
  ai_fallback_remove: "system_setting",
  ping_live: "ping_live",
};

function envProviderKey(providerId: string): string {
  if (providerId === "openrouter") return process.env.OPENROUTER_API_KEY || "";
  if (providerId === "openai") return process.env.OPENAI_API_KEY || "";
  return "";
}

export async function GET() {
  try {
    const { role, userId: actorId } = await requirePlatformAccess("admin_read");
    const rawUsers = await getAdminUsers();
    // Never ship password hashes (or session internals) to the browser.
    const users = (rawUsers as Array<Record<string, unknown>>).map((u) => {
      const safe = { ...u };
      delete safe.password;
      delete safe.session_version;
      return safe;
    });
    const blockedDevices = await getBlockedDevices();
    const liveVisitors = await getLiveVisitors();

    const activeSubscriptions = (users as Array<{ status: string }>).filter((u) => u.status === "active").length;
    const paidSubscriptions = (users as Array<{ plan: string }>).filter((u) => u.plan !== "free").length;
    const since30d = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const newUsers30d = (users as Array<{ created_at?: string }>).filter(
      (u) => u.created_at && Date.parse(u.created_at) >= since30d
    ).length;
    const byPlan: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    for (const u of users as Array<{ plan?: string; status?: string }>) {
      byPlan[u.plan || "unknown"] = (byPlan[u.plan || "unknown"] || 0) + 1;
      byStatus[u.status || "unknown"] = (byStatus[u.status || "unknown"] || 0) + 1;
    }
    const auditRecent =
      role === "super_admin" || role === "readonly_admin" ? await getAuditLog(50) : [];

    // Server-only secrets (owner directive): provider keys NEVER leave the
    // server — not even to the super admin's browser. Clients get redacted
    // values plus presence metadata; all provider operations run server-side.
    const rawSystemSettings = await getSystemSettings();
    const { settings: safeSystemSettings, configuredSettingKeys } =
      redactSystemSettingsForClient(rawSystemSettings);
    let configuredProviders: string[] = [];
    let fallbackChain: Array<{ provider: string; baseUrl: string; model: string }> = [];
    if (role === "super_admin") {
      const legacy = await getSettings(actorId).catch(() => ({} as Record<string, string>));
      configuredProviders = AI_PROVIDERS.filter(
        (p) => resolveStoredProviderKey(rawSystemSettings, p.id, legacy) || envProviderKey(p.id)
      ).map((p) => p.id);
      fallbackChain = sanitizeFallbackChainForClient(
        parseFallbackChainServer(rawSystemSettings.ai_fallbacks || legacy.ai_fallbacks)
      );
    }

    // Role-specific DTOs (F11): least-privilege fields/sections per role.
    const shaped = shapeAdminPayload(
      {
        users,
        blockedDevices,
        liveVisitors,
        systemSettings: safeSystemSettings,
        auditRecent,
      },
      role
    );
    return NextResponse.json({
      ...shaped,
      myRole: role,
      configuredSettingKeys: role === "super_admin" ? configuredSettingKeys : [],
      configuredProviders,
      fallbackChain,
      stats: {
        totalUsers: users.length,
        activeSubscriptions,
        paidSubscriptions,
        blockedDevicesCount: blockedDevices.length,
        liveGuestsCount: liveVisitors.length,
        newUsers30d,
        byPlan,
        byStatus,
      },
    });
  } catch (error: unknown) {
    if (error instanceof Response) return error;
    console.error("Admin GET Error:", error);
    const msg = error instanceof Error ? error.message : "Error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { action } = body;
    const mapped = ACTION_PLATFORM[String(action)];
    if (!mapped) {
      return NextResponse.json({ error: "Invalid admin action" }, { status: 400 });
    }
    const { userId: actorId } = await requirePlatformAccess(mapped);
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;

    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (mapped !== "ping_live" && reason.length < 3) {
      return NextResponse.json(
        { error: "سبب الإجراء مطلوب (3 أحرف على الأقل) — يُسجل في سجل التدقيق" },
        { status: 400 }
      );
    }

    if (action === "update_subscription") {
      const { userId, expiresAt } = body;
      const validated = validateSubscriptionInput({
        plan: body.plan,
        status: body.status,
        expiresAtIso: expiresAt ?? null,
      });
      await adminUpdateSubscription({
        actorId,
        targetUserId: Number(userId),
        plan: validated.plan,
        status: validated.status,
        expiresAtIso: validated.expiresAtIso,
        reason,
        ip,
      });
      return NextResponse.json({ success: true });
    }

    if (action === "quick_grant_plan") {
      const { userId } = body;
      const validated = validateSubscriptionInput({
        plan: body.plan,
        status: "active",
        grantDays: body.days,
      });
      const expiresAt = new Date(Date.now() + validated.grantDays! * 24 * 60 * 60 * 1000).toISOString();
      await adminUpdateSubscription({
        actorId,
        targetUserId: Number(userId),
        plan: validated.plan,
        status: "active",
        expiresAtIso: validated.plan === "lifetime" || validated.plan === "free" ? null : expiresAt,
        reason,
        ip,
      });
      return NextResponse.json({ success: true, expiresAt: validated.plan === "lifetime" || validated.plan === "free" ? null : expiresAt });
    }

    if (action === "reset_password") {
      const { userId, newPassword } = body;
      if (typeof newPassword !== "string" || newPassword.length < 8) {
        return NextResponse.json(
          { error: "كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل" },
          { status: 400 }
        );
      }
      await adminResetPassword({
        actorId,
        targetUserId: Number(userId),
        newPasswordHash: hashPassword(newPassword),
        reason,
        ip,
      });
      return NextResponse.json({ success: true });
    }

    if (action === "toggle_admin" || action === "set_platform_role") {
      const { userId } = body;
      const role =
        action === "toggle_admin"
          ? body.isAdmin
            ? "super_admin"
            : null
          : body.role ?? null;
      await adminSetPlatformRole({
        actorId,
        targetUserId: Number(userId),
        role,
        reason,
        ip,
      });
      return NextResponse.json({ success: true });
    }

    // Fallback chain is built server-side from stored keys (owner directive:
    // the browser never holds provider keys, so it cannot embed them either).
    if (action === "ai_fallback_upsert" || action === "ai_fallback_remove") {
      const providerId = String(body.providerId || "").trim();
      if (!providerId) {
        return NextResponse.json({ error: "providerId مطلوب" }, { status: 400 });
      }
      const sys = await getSystemSettings();
      const chain = parseFallbackChainServer(sys.ai_fallbacks);
      let next = chain;
      if (action === "ai_fallback_upsert") {
        const baseUrl = String(body.baseUrl || "").trim();
        const model = String(body.model || "").trim();
        if (!/^https?:\/\//i.test(baseUrl) || !model) {
          return NextResponse.json(
            { error: "رابط المزود والموديل مطلوبان لسلسلة الاحتياط" },
            { status: 400 }
          );
        }
        const legacy = await getSettings(actorId).catch(() => ({} as Record<string, string>));
        const apiKey = resolveStoredProviderKey(sys, providerId, legacy) || envProviderKey(providerId);
        if (!apiKey) {
          return NextResponse.json(
            { error: "لا يوجد مفتاح محفوظ على السيرفر لهذا المزود — احفظ مفتاحه أولاً" },
            { status: 400 }
          );
        }
        next = upsertFallbackEntry(chain, { provider: providerId, baseUrl, apiKey, model });
      } else {
        next = removeFallbackEntry(chain, providerId);
      }
      await adminUpdateSystemSetting({
        actorId,
        key: "ai_fallbacks",
        value: JSON.stringify(next),
        description: "ai_fallbacks",
        reason,
        ip,
      });
      return NextResponse.json({
        success: true,
        fallbackChain: sanitizeFallbackChainForClient(next),
      });
    }

    if (action === "update_system_setting") {
      const { key, value, description } = body;
      // Never persist the redaction mask over a real server-side secret.
      if (String(value) === "[redacted]") {
        return NextResponse.json(
          { error: "هذه قيمة سرية محفوظة على السيرفر — لا تُعرض ولا تُكتب من المتصفح" },
          { status: 400 }
        );
      }
      await adminUpdateSystemSetting({
        actorId,
        key: String(key),
        value: String(value),
        description: description ? String(description) : null,
        reason,
        ip,
      });
      return NextResponse.json({ success: true });
    }

    if (action === "toggle_block_user") {
      const { userId, isBlocked } = body;
      await adminSetBlocked({
        actorId,
        targetUserId: Number(userId),
        blocked: Boolean(isBlocked),
        reason,
        ip,
      });
      return NextResponse.json({ success: true });
    }

    if (action === "block_device") {
      const { deviceId, ipAddress } = body;
      // Atomic (F8): device row + audit row in one DB transaction.
      await adminBlockDevice({
        actorId,
        deviceId: String(deviceId),
        ip: ipAddress ? String(ipAddress) : ip,
        reason,
      });
      return NextResponse.json({ success: true });
    }

    if (action === "unblock_device") {
      const { deviceId } = body;
      await adminUnblockDevice({ actorId, deviceId: String(deviceId), reason, ip });
      return NextResponse.json({ success: true });
    }

    if (action === "ping_live") {
      const { sessionId, ip: visitorIp, deviceInfo, page } = body;
      await recordLiveVisitor({ sessionId, ip: visitorIp, deviceInfo, page });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Invalid admin action" }, { status: 400 });
  } catch (error: unknown) {
    if (error instanceof Response) return error;
    if (error instanceof PlatformAccessDeniedError) {
      return NextResponse.json(
        { error: error.message.replace("PLATFORM_ACCESS_DENIED: ", "") },
        { status: 403 }
      );
    }
    if (error instanceof RangeError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof Error && error.message.includes("INVALID_SUBSCRIPTION_INPUT")) {
      return NextResponse.json(
        { error: error.message.replace(/.*INVALID_SUBSCRIPTION_INPUT:\s*/, "") },
        { status: 400 }
      );
    }
    console.error("Admin POST Error:", error);
    const msg = error instanceof Error ? error.message : "Error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
