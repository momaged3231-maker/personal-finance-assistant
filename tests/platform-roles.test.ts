import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  evaluateAdminAccess,
  evaluatePlatformAccess,
  resolvePlatformRole,
  type AdminUserLike,
  type PlatformAction,
} from "../lib/subscription";
import {
  formatImpersonationCookieValue,
  parseImpersonationCookieValue,
} from "../lib/session";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOW = Date.parse("2026-12-12T00:00:00Z");
const GOOD = { isImpersonating: false, sessionVersionValid: true, nowMs: NOW };

const user = (over: Partial<AdminUserLike> = {}): AdminUserLike => ({
  is_admin: false,
  platform_role: null,
  plan: "lifetime",
  status: "active",
  is_blocked: 0,
  expires_at: null,
  ...over,
});

test("resolvePlatformRole: explicit role wins; legacy is_admin maps to super_admin; customers get null", () => {
  assert.equal(resolvePlatformRole(user({ platform_role: "billing_admin" })), "billing_admin");
  assert.equal(resolvePlatformRole(user({ platform_role: "support_admin", is_admin: true })), "support_admin");
  assert.equal(resolvePlatformRole(user({ is_admin: true })), "super_admin");
  assert.equal(resolvePlatformRole(user({ is_admin: 1 })), "super_admin");
  assert.equal(resolvePlatformRole(user({ is_admin: false, plan: "annual" })), null, "paying customer is NOT admin");
  assert.equal(resolvePlatformRole(user({ platform_role: "bogus" })), null);
  assert.equal(resolvePlatformRole(null), null);
});

test("platform_role alone grants admin standing (no is_admin needed)", () => {
  assert.equal(evaluateAdminAccess(user({ platform_role: "readonly_admin" }), GOOD), true);
  assert.equal(evaluatePlatformAccess(user({ platform_role: "readonly_admin" }), "admin_read", GOOD), true);
});

test("role matrix: each role only gets its actions", () => {
  const roleUser = (role: string) => user({ platform_role: role });
  const actions: PlatformAction[] = [
    "admin_read", "subscription_update", "block_user", "device_block",
    "reset_password", "platform_role_set", "system_setting", "impersonate",
    "audit_read", "ping_live",
  ];
  const expect: Record<string, PlatformAction[]> = {
    super_admin: actions,
    support_admin: ["admin_read", "block_user", "device_block", "impersonate", "ping_live"],
    billing_admin: ["admin_read", "subscription_update", "ping_live"],
    readonly_admin: ["admin_read", "audit_read"],
  };
  for (const [role, allowed] of Object.entries(expect)) {
    for (const action of actions) {
      assert.equal(
        evaluatePlatformAccess(roleUser(role), action, GOOD),
        allowed.includes(action),
        `${role} × ${action}`
      );
    }
  }
});

test("standing still applies to platform roles: blocked/expired/stale/impersonating denied", () => {
  assert.equal(evaluatePlatformAccess(user({ platform_role: "super_admin", is_blocked: 1 }), "admin_read", GOOD), false);
  assert.equal(evaluatePlatformAccess(user({ platform_role: "super_admin", status: "suspended" }), "admin_read", GOOD), false);
  assert.equal(
    evaluatePlatformAccess(user({ platform_role: "billing_admin", plan: "monthly", expires_at: "2020-01-01T00:00:00Z" }), "subscription_update", GOOD),
    false
  );
  assert.equal(
    evaluatePlatformAccess(user({ platform_role: "super_admin" }), "admin_read", { ...GOOD, isImpersonating: true }),
    false
  );
  assert.equal(
    evaluatePlatformAccess(user({ platform_role: "super_admin" }), "admin_read", { ...GOOD, sessionVersionValid: false }),
    false
  );
});

test("impersonation cookie format: round-trip, expiry, legacy rejection", () => {
  const exp = NOW + 15 * 60 * 1000;
  const v = formatImpersonationCookieValue(42, exp);
  assert.equal(v, `imp:42:${exp}`);
  assert.deepEqual(parseImpersonationCookieValue(v, NOW), { userId: 42, expiresAt: exp });
  assert.equal(parseImpersonationCookieValue(v, exp), null, "expired at boundary");
  assert.equal(parseImpersonationCookieValue(v, exp + 1), null);
  assert.equal(parseImpersonationCookieValue("42", NOW), null, "legacy bare numeric impersonation is rejected");
  assert.equal(parseImpersonationCookieValue("imp:42", NOW), null);
  assert.equal(parseImpersonationCookieValue("imp:0:9999999999999", NOW), null);
  assert.equal(parseImpersonationCookieValue("", NOW), null);
  assert.equal(parseImpersonationCookieValue(undefined, NOW), null);
});

test("F11: shapeUsersForRole gives each role only its field allowlist", async () => {
  const { shapeUsersForRole } = await import("../lib/platform");
  const row = {
    id: 5, name: "Cust", email: "c@x.test", plan: "monthly", status: "active",
    expires_at: "2027-01-01", platform_role: "billing_admin", is_admin: true,
    is_blocked: 0, device_id: "dev-123", created_at: "2026-01-01", password: "x", session_version: 3,
  };
  const keys = (r: string) => Object.keys(shapeUsersForRole([row], r as never)[0]).sort();

  assert.deepEqual(keys("super_admin"), ["created_at", "device_id", "email", "expires_at", "id", "is_admin", "is_blocked", "name", "plan", "platform_role", "status"]);
  assert.deepEqual(keys("support_admin"), ["created_at", "email", "expires_at", "id", "is_blocked", "name", "plan", "status"]);
  assert.deepEqual(keys("billing_admin"), ["created_at", "email", "expires_at", "id", "name", "plan", "status"]);
  assert.deepEqual(keys("readonly_admin"), ["created_at", "id", "name", "plan", "status"]);
  // Secrets/session internals never ship at any role:
  for (const r of ["super_admin", "support_admin", "billing_admin", "readonly_admin"]) {
    assert.equal("password" in shapeUsersForRole([row], r as never)[0], false, r);
    assert.equal("session_version" in shapeUsersForRole([row], r as never)[0], false, r);
  }
});

test("F11: shapeAdminPayload gates devices/visitors/settings/audit by role", async () => {
  const { shapeAdminPayload } = await import("../lib/platform");
  const parts = {
    users: [{ id: 1, device_id: "d", email: "a@b.c" }],
    blockedDevices: [{ device_id: "d" }],
    liveVisitors: [{ ip_address: "1.2.3.4" }],
    systemSettings: { platform_name: "Sahby", ai_api_key: "k" },
    auditRecent: [{ id: 9 }],
  };
  const sup = shapeAdminPayload(parts, "super_admin");
  assert.equal(sup.blockedDevices.length, 1);
  assert.equal(sup.liveVisitors.length, 1);
  assert.equal(Object.keys(sup.systemSettings).length, 2);
  assert.equal(sup.auditRecent.length, 1);

  const sup2 = shapeAdminPayload(parts, "support_admin");
  assert.equal(sup2.blockedDevices.length, 1, "support may block devices");
  assert.equal(sup2.liveVisitors.length, 0, "support must not see visitor data");
  assert.deepEqual(sup2.systemSettings, {}, "support must not see platform settings");
  assert.equal(sup2.auditRecent.length, 0, "support must not read audit log");

  const bil = shapeAdminPayload(parts, "billing_admin");
  assert.equal(bil.blockedDevices.length, 0);
  assert.deepEqual(bil.systemSettings, {});
  assert.equal(bil.auditRecent.length, 0);

  const ro = shapeAdminPayload(parts, "readonly_admin");
  assert.equal(ro.blockedDevices.length, 0);
  assert.equal(ro.liveVisitors.length, 0);
  assert.deepEqual(ro.systemSettings, {});
  assert.equal(ro.auditRecent.length, 1, "readonly may read audit");
});

test("F12: validateSubscriptionInput allowlists, integer days with max, expiry consistency", async () => {
  const { validateSubscriptionInput, MAX_GRANT_DAYS } = await import("../lib/subscription");

  // Happy paths
  const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const monthly = validateSubscriptionInput({ plan: "monthly", status: "active", expiresAtIso: future });
  assert.equal(monthly.plan, "monthly");
  assert.equal(monthly.expiresAtIso, future);
  const free = validateSubscriptionInput({ plan: "free", status: "pending", expiresAtIso: "2027-01-13T00:00:00.000Z" });
  assert.equal(free.expiresAtIso, null, "free never expires by date");
  const lifetime = validateSubscriptionInput({ plan: "lifetime", status: "active", expiresAtIso: "2027-01-13" });
  assert.equal(lifetime.expiresAtIso, null, "lifetime expiry is normalized away");
  const grant = validateSubscriptionInput({ plan: "annual", status: "active", grantDays: 365 });
  assert.equal(grant.grantDays, 365);
  assert.equal(validateSubscriptionInput({ plan: "monthly", status: "active", grantDays: MAX_GRANT_DAYS }).grantDays, MAX_GRANT_DAYS);

  // Invalid plan/status
  assert.throws(() => validateSubscriptionInput({ plan: "enterprise", status: "active" }), RangeError);
  assert.throws(() => validateSubscriptionInput({ plan: "monthly", status: "banned" }), RangeError);
  assert.throws(() => validateSubscriptionInput({ plan: 42, status: "active" }), RangeError);
  assert.throws(() => validateSubscriptionInput({ plan: "monthly", status: undefined }), RangeError);

  // Fractional / non-positive / excessive durations
  for (const bad of [1.5, 0, -10, MAX_GRANT_DAYS + 1, 999999, "abc", NaN]) {
    assert.throws(
      () => validateSubscriptionInput({ plan: "monthly", status: "active", grantDays: bad }),
      RangeError,
      String(bad)
    );
  }

  // Invalid expiry dates
  assert.throws(() => validateSubscriptionInput({ plan: "monthly", status: "active", expiresAtIso: "not-a-date" }), RangeError);
  assert.throws(() => validateSubscriptionInput({ plan: "annual", status: "active", expiresAtIso: "2027-13-45" }), RangeError);

  // F12 closure: ACTIVE paid plans require a FUTURE expiry (API + RPC parity)
  assert.throws(
    () => validateSubscriptionInput({ plan: "monthly", status: "active" }),
    /يتطلب تاريخ انتهاء/
  );
  assert.throws(
    () => validateSubscriptionInput({ plan: "annual", status: "active", expiresAtIso: "2020-01-01T00:00:00.000Z" }),
    /المستقبل/
  );
  // Non-active paid statuses may omit expiry; grantDays satisfies the requirement.
  assert.equal(validateSubscriptionInput({ plan: "monthly", status: "pending" }).expiresAtIso, null);
  assert.equal(validateSubscriptionInput({ plan: "monthly", status: "expired" }).expiresAtIso, null);
  assert.equal(validateSubscriptionInput({ plan: "monthly", status: "active", grantDays: 30 }).grantDays, 30);
});

test("F12 regression: RPC and route both enforce subscription allowlists", () => {
  const schema = readFileSync(join(root, "supabase_schema.sql"), "utf8");
  assert.equal(schema.includes("INVALID_SUBSCRIPTION_INPUT: invalid plan"), true);
  assert.equal(schema.includes("INVALID_SUBSCRIPTION_INPUT: invalid status"), true);
  assert.equal(schema.includes("active paid plan requires a future expiry"), true);
  const route = readFileSync(join(root, "app/api/admin/route.ts"), "utf8");
  assert.equal(route.includes("validateSubscriptionInput"), true);
});

test("F5 completion: ProvidersTab writes ONLY via audited system-settings API, reads platform-first", () => {
  const tab = readFileSync(join(root, "components/ProvidersTab.tsx"), "utf8");
  assert.equal(tab.includes('action: "update_setting"'), false, "legacy admin-row write path must be gone");
  assert.equal(tab.includes('action: "update_system_setting"'), true);
  assert.equal(tab.includes("saveSystemSettings"), true);
  const ai = readFileSync(join(root, "lib/ai/providers.ts"), "utf8");
  const sysIdx = ai.indexOf("const sys = await getSystemSettings()");
  const legacyIdx = ai.indexOf("const settings = await getSettings(configOwnerId)");
  assert.ok(sysIdx > 0 && legacyIdx > sysIdx, "system_settings must be read before legacy admin-row settings");
});

test("owner directive: platform AI keys are super-admin only (classification + stripping)", async () => {
  const { isPlatformAiConfigKey, isSecretAiSettingKey, stripAiSettings } = await import("../lib/platform");

  for (const k of ["ai_provider", "ai_model", "ai_model_groq", "ai_base_url", "ai_key_openai", "ai_api_key", "openai_key", "ai_fallbacks", "ai_tone", "assistant_name", "assistant_persona"]) {
    assert.equal(isPlatformAiConfigKey(k), true, k);
  }
  for (const k of ["assistant_memory", "monthly_salary", "currency_symbol", "custom_goal"]) {
    assert.equal(isPlatformAiConfigKey(k), false, k);
  }
  assert.equal(isSecretAiSettingKey("ai_key_openai"), true);
  assert.equal(isSecretAiSettingKey("ai_fallbacks"), true, "fallback chain embeds raw keys");
  assert.equal(isSecretAiSettingKey("ai_provider"), false);

  const settings = {
    ai_provider: "openrouter",
    ai_key_openai: "sk-secret",
    ai_fallbacks: '[{"apiKey":"sk-x"}]',
    ai_tone: "friendly",
    assistant_name: "صحبي",
    assistant_memory: "my own notes",
    monthly_salary: "15000",
  };
  // Non-super: ALL platform AI keys gone, personal keys preserved.
  assert.deepEqual(stripAiSettings(settings, { superAdmin: false }), {
    assistant_memory: "my own notes",
    monthly_salary: "15000",
  });
  // Super: secrets still stripped from generic settings payloads; persona/config names remain.
  assert.deepEqual(stripAiSettings(settings, { superAdmin: true }), {
    ai_provider: "openrouter",
    ai_tone: "friendly",
    assistant_name: "صحبي",
    assistant_memory: "my own notes",
    monthly_salary: "15000",
  });
});

test("owner directive regression: finance settings endpoint blocks/strips AI keys; knowledge+ai-test are super-only", () => {
  const finance = readFileSync(join(root, "app/api/finance/route.ts"), "utf8");
  assert.equal(finance.includes("isPlatformAiConfigKey"), true);
  assert.equal(finance.includes("isSecretAiSettingKey"), true);
  assert.equal(finance.includes("stripAiSettings"), true);
  for (const rel of ["app/api/knowledge/route.ts", "app/api/ai/test/route.ts"]) {
    const src = readFileSync(join(root, rel), "utf8");
    assert.equal(src.includes('requirePlatformAccess("system_setting")'), true, rel);
    assert.equal(src.includes("isCurrentUserAdmin"), false, rel);
  }
  const ai = readFileSync(join(root, "lib/ai.ts"), "utf8");
  const persona = readFileSync(join(root, "lib/ai/persona.ts"), "utf8");
  const prompts = readFileSync(join(root, "lib/ai/prompts.ts"), "utf8");
  assert.equal(persona.includes("getSystemSettings"), true, "persona source is system_settings only");
  assert.equal(persona.includes("assistant_name"), true, "persona resolves platform settings");
  assert.equal(ai.includes("loadPersonaSettings()"), true, "ai.ts loads persona via the single-source loader");
  assert.equal(ai.includes("getAiConfigOwnerId"), false, "persona never picks an admin row");
  assert.equal(prompts.includes("customPersona ? `"), true, "custom persona is actually injected into the prompt");
  assert.equal(prompts.includes("aiTone ? `"), true, "tone is actually injected into the prompt");
});

test("simplification: AI/providers/knowledge live only in /super-admin; customer settings keep only their own memory", () => {
  const settings = readFileSync(join(root, "app/settings/page.tsx"), "utf8");
  assert.equal(settings.includes("ProvidersTab"), false, "providers UI removed from customer settings");
  assert.equal(settings.includes('"ai" | "providers"'), false, "ai/providers tabs removed from settings");
  assert.equal(settings.includes('activeTab === "ai"'), false);
  assert.equal(settings.includes('activeTab === "providers"'), false);
  // The customer's own assistant-memory notes remain available in Personal tab:
  assert.equal(settings.includes("ذاكرة المساعد عني"), true);
  assert.equal(settings.includes("assistant_memory"), true);

  const superAdmin = readFileSync(join(root, "app/super-admin/page.tsx"), "utf8");
  assert.equal(superAdmin.includes("<ProvidersTab"), true, "providers managed from the Super Admin console");
  assert.equal(superAdmin.includes("<KnowledgeManager"), true, "knowledge curation in the Super Admin console");
  assert.equal(superAdmin.includes("الأجهزة المحظورة"), true, "blocked-device management absorbed");
  assert.equal(superAdmin.includes("تخصيص اشتراك"), true, "custom subscription editor absorbed");
  assert.equal(superAdmin.includes("شخصية المساعد والمحادثة"), true, "persona/tone form absorbed");
  assert.equal(superAdmin.includes('href="/admin"'), false, "legacy panel link removed");

  // Legacy panel gone; /admin redirects to the single console.
  assert.equal(existsSync(join(root, "app/admin/page.tsx")), false, "old /admin page deleted");
  const proxy = readFileSync(join(root, "proxy.ts"), "utf8");
  assert.equal(proxy.includes('pathname === "/admin"'), true, "proxy redirects /admin");
  assert.equal(proxy.includes('"/super-admin"'), true);
});

test("owner directive: AI provider keys never reach the browser (redaction + presence metadata)", async () => {
  const {
    redactSystemSettingsForClient,
    redactSecretMaterial,
    resolveStoredProviderKey,
    parseFallbackChainServer,
    upsertFallbackEntry,
    removeFallbackEntry,
    sanitizeFallbackChainForClient,
  } = await import("../lib/platform");

  const fb = JSON.stringify([
    { provider: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "sk-chain", model: "llama" },
  ]);
  const { settings, configuredSettingKeys } = redactSystemSettingsForClient({
    ai_provider: "openrouter",
    ai_key_openai: "sk-live",
    ai_api_key: "sk-shared",
    ai_fallbacks: fb,
    ai_tone: "friendly",
    custom_token: "tok-value",
  });
  assert.equal(settings.ai_key_openai, "[redacted]");
  assert.equal(settings.ai_api_key, "[redacted]");
  assert.equal(settings.ai_fallbacks, "[redacted]");
  assert.equal(settings.custom_token, "[redacted]");
  assert.equal(settings.ai_provider, "openrouter");
  assert.equal(settings.ai_tone, "friendly");
  for (const k of ["ai_key_openai", "ai_api_key", "ai_fallbacks", "custom_token"]) {
    assert.equal(configuredSettingKeys.includes(k), true, k);
  }
  assert.equal(JSON.stringify(settings).includes("sk-live"), false);
  assert.equal(JSON.stringify(settings).includes("sk-chain"), false);
  assert.equal(JSON.stringify(settings).includes("tok-value"), false);

  // Audit payloads: secret snapshots and keys embedded in JSON strings.
  const red = redactSecretMaterial({
    after_data: { key: "ai_fallbacks", value: fb },
    before_data: { password: "plain-old", session_version: 2 },
  }) as { after_data: { value: string }; before_data: { password: string; session_version: number } };
  assert.equal(JSON.stringify(red).includes("sk-chain"), false);
  assert.equal(red.after_data.value, "[redacted]");
  assert.equal(red.before_data.password, "[redacted]");
  assert.equal(red.before_data.session_version, 2);
  const chainStr = redactSecretMaterial(
    JSON.stringify([{ provider: "groq", apiKey: "sk-chain", model: "m" }])
  ) as string;
  assert.equal(chainStr.includes("sk-chain"), false);
  assert.equal(chainStr.includes("[redacted]"), true);

  // Server-side stored-key resolution + chain ops.
  const sys = {
    ai_key_groq: "k-groq",
    ai_provider: "openrouter",
    ai_api_key: "k-shared",
    ai_fallbacks: fb,
  };
  assert.equal(resolveStoredProviderKey(sys, "groq"), "k-groq");
  assert.equal(resolveStoredProviderKey(sys, "openrouter"), "k-shared");
  assert.equal(resolveStoredProviderKey(sys, "openai"), "");
  assert.equal(resolveStoredProviderKey({}, "groq", { ai_fallbacks: fb }), "sk-chain");
  const chain = parseFallbackChainServer(fb);
  assert.equal(chain[0].apiKey, "sk-chain");
  const up = upsertFallbackEntry(chain, {
    provider: "groq",
    baseUrl: "https://x",
    apiKey: "k-groq",
    model: "m2",
  });
  assert.equal(up.length, 1);
  assert.equal(up[0].model, "m2");
  assert.equal(removeFallbackEntry(up, "groq").length, 0);
  assert.deepEqual(sanitizeFallbackChainForClient(chain), [
    { provider: "groq", baseUrl: "https://api.groq.com/openai/v1", model: "llama" },
  ]);
});

test("owner directive regression: no key material flows to the browser (admin payload, ProvidersTab, provider proxies)", () => {
  const admin = readFileSync(join(root, "app/api/admin/route.ts"), "utf8");
  assert.equal(admin.includes("redactSystemSettingsForClient"), true);
  assert.equal(admin.includes("? await getSystemSettings() : redactSettings"), false, "super no longer receives raw system settings");
  assert.equal(admin.includes("ai_fallback_upsert"), true);
  assert.equal(admin.includes("configuredProviders"), true);
  assert.equal(admin.includes('String(value) === "[redacted]"'), true, "redaction mask can never overwrite a stored secret");

  const tab = readFileSync(join(root, "components/ProvidersTab.tsx"), "utf8");
  assert.equal(tab.includes("/api/ai/models"), true);
  assert.equal(tab.includes("ai_fallback_upsert"), true);
  assert.equal(tab.includes("configuredProviders"), true);
  assert.equal(tab.includes("legacy.ai_api_key"), false, "no legacy key migration through the browser");
  assert.equal(tab.includes("`${p.baseUrl.replace"), false, "no direct browser->provider calls");
  assert.equal(tab.includes("setDraftKey(keys"), false, "key field never prefilled from payloads");
  assert.equal(tab.includes("[`ai_key_${prov.id}`] || \"\""), false, "client never reads stored key values");

  const testRoute = readFileSync(join(root, "app/api/ai/test/route.ts"), "utf8");
  assert.equal(testRoute.includes("resolveStoredProviderKey"), true);
  const modelsRoute = readFileSync(join(root, "app/api/ai/models/route.ts"), "utf8");
  assert.equal(modelsRoute.includes('requirePlatformAccess("system_setting")'), true);

  const ai = readFileSync(join(root, "lib/ai/providers.ts"), "utf8");
  assert.equal(ai.includes("sys[`ai_key_${fb.provider}`]"), true, "runtime chain prefers stored platform keys");

  const schema = readFileSync(join(root, "supabase_schema.sql"), "utf8");
  assert.equal(schema.includes("p_key = 'ai_fallbacks'"), true, "audit redaction covers the fallback chain");
});

test("regression: schema has platform_role, audit_log, atomic RPCs with execute revoked from PUBLIC", () => {
  const schema = readFileSync(join(root, "supabase_schema.sql"), "utf8");
  assert.equal(schema.includes("platform_role TEXT"), true);
  assert.equal(schema.includes("CREATE TABLE IF NOT EXISTS public.audit_log"), true);
  for (const fn of [
    "admin_update_subscription",
    "admin_set_blocked",
    "admin_reset_password",
    "admin_set_platform_role",
    "admin_update_system_setting",
    "platform_resolve_role",
  ]) {
    assert.equal(schema.includes(`FUNCTION public.${fn}`), true, fn);
  }
  assert.equal(schema.includes("REVOKE ALL ON FUNCTION public.admin_update_subscription"), true);
  assert.equal(schema.includes("GRANT EXECUTE ON FUNCTION public.admin_update_subscription"), true);
  // Audit log must never store password material.
  const resetFn = schema.slice(schema.indexOf("FUNCTION public.admin_reset_password"), schema.indexOf("FUNCTION public.admin_set_platform_role"));
  assert.equal(resetFn.includes("[redacted]"), true);
});
