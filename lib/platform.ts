import { requireSupabase } from "./supabase";
import type { PlatformRole } from "./subscription";

/**
 * Platform (Super Admin) server operations.
 *
 * Sensitive mutations go through Postgres RPC functions that perform the
 * change AND write the audit_log row in ONE transaction — the audit trail
 * can neither be skipped nor diverge from the mutation. Role/Session checks
 * happen in the app (`requirePlatformAccess`) AND are re-derived inside each
 * RPC from the actor row (`platform_resolve_role`), so calling an RPC
 * directly still enforces standing + role.
 */

export class PlatformAccessDeniedError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "PlatformAccessDeniedError";
  }
}

async function callAdminRpc(fn: string, params: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await requireSupabase().rpc(fn, params);
  if (error) {
    if (String(error.message || "").includes("PLATFORM_ACCESS_DENIED")) {
      throw new PlatformAccessDeniedError(error.message);
    }
    throw error;
  }
  return data;
}

export function adminUpdateSubscription(args: {
  actorId: number;
  targetUserId: number;
  plan: string;
  status: string;
  expiresAtIso: string | null;
  reason: string;
  ip?: string | null;
}): Promise<unknown> {
  return callAdminRpc("admin_update_subscription", {
    p_actor_id: args.actorId,
    p_target_user_id: args.targetUserId,
    p_plan: args.plan,
    p_status: args.status,
    p_expires_at: args.expiresAtIso,
    p_reason: args.reason,
    p_ip: args.ip ?? null,
  });
}

export function adminSetBlocked(args: {
  actorId: number;
  targetUserId: number;
  blocked: boolean;
  reason: string;
  ip?: string | null;
}): Promise<unknown> {
  return callAdminRpc("admin_set_blocked", {
    p_actor_id: args.actorId,
    p_target_user_id: args.targetUserId,
    p_blocked: args.blocked,
    p_reason: args.reason,
    p_ip: args.ip ?? null,
  });
}

export function adminResetPassword(args: {
  actorId: number;
  targetUserId: number;
  newPasswordHash: string;
  reason: string;
  ip?: string | null;
}): Promise<unknown> {
  return callAdminRpc("admin_reset_password", {
    p_actor_id: args.actorId,
    p_target_user_id: args.targetUserId,
    p_new_password_hash: args.newPasswordHash,
    p_reason: args.reason,
    p_ip: args.ip ?? null,
  });
}

export function adminSetPlatformRole(args: {
  actorId: number;
  targetUserId: number;
  role: PlatformRole | null;
  reason: string;
  ip?: string | null;
}): Promise<unknown> {
  return callAdminRpc("admin_set_platform_role", {
    p_actor_id: args.actorId,
    p_target_user_id: args.targetUserId,
    p_role: args.role,
    p_reason: args.reason,
    p_ip: args.ip ?? null,
  });
}

export function adminUpdateSystemSetting(args: {
  actorId: number;
  key: string;
  value: string;
  description?: string | null;
  reason: string;
  ip?: string | null;
}): Promise<unknown> {
  return callAdminRpc("admin_update_system_setting", {
    p_actor_id: args.actorId,
    p_key: args.key,
    p_value: args.value,
    p_description: args.description ?? null,
    p_reason: args.reason,
    p_ip: args.ip ?? null,
  });
}

export interface AuditLogEntryInput {
  actorUserId: number;
  actorRole: PlatformRole | string;
  action: string;
  targetTable?: string | null;
  targetId?: number | null;
  targetUserId?: number | null;
  reason?: string | null;
  beforeData?: unknown;
  afterData?: unknown;
  ip?: string | null;
}

/**
 * Direct audit insert for operations without a data mutation to wrap
 * atomically (impersonation start/end). Callers must insert BEFORE granting
 * the capability (fail closed if auditing fails).
 */
export async function writeAuditLog(entry: AuditLogEntryInput): Promise<void> {
  const { error } = await requireSupabase().from("audit_log").insert({
    actor_user_id: entry.actorUserId,
    actor_role: entry.actorRole,
    action: entry.action,
    target_table: entry.targetTable ?? null,
    target_id: entry.targetId ?? null,
    target_user_id: entry.targetUserId ?? null,
    reason: entry.reason ?? null,
    before_data: entry.beforeData ?? null,
    after_data: entry.afterData ?? null,
    ip_address: entry.ip ?? null,
  });
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Role-specific admin DTOs (Phase 3.1 / F11): least-privilege field allowlists.
// The shared admin GET previously shipped SELECT * rows (minus password /
// session_version) plus device lists, visitor rows and settings to every
// admin role. Each role now receives only what its workflows need.
// ---------------------------------------------------------------------------

const USER_FIELDS_BY_ROLE: Record<PlatformRole, string[]> = {
  super_admin: ["id", "name", "email", "plan", "status", "expires_at", "platform_role", "is_admin", "is_blocked", "device_id", "created_at"],
  support_admin: ["id", "name", "email", "plan", "status", "expires_at", "is_blocked", "created_at"],
  billing_admin: ["id", "name", "email", "plan", "status", "expires_at", "created_at"],
  readonly_admin: ["id", "name", "plan", "status", "created_at"],
};

export function shapeUsersForRole(
  users: Array<Record<string, unknown>>,
  role: PlatformRole
): Array<Record<string, unknown>> {
  const fields = USER_FIELDS_BY_ROLE[role];
  return users.map((u) => {
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      if (f in u) out[f] = u[f];
    }
    return out;
  });
}

export interface AdminPayloadParts {
  users: Array<Record<string, unknown>>;
  blockedDevices: Array<Record<string, unknown>>;
  liveVisitors: Array<Record<string, unknown>>;
  systemSettings: Record<string, string>;
  auditRecent: Array<Record<string, unknown>>;
}

/**
 * Gate whole sections by role: device list only super/support, live visitors
 * and platform settings only super, audit log only super/readonly.
 * (Secret-like setting values are additionally redacted by the caller.)
 */
export function shapeAdminPayload(parts: AdminPayloadParts, role: PlatformRole) {
  return {
    users: shapeUsersForRole(parts.users, role),
    blockedDevices: role === "super_admin" || role === "support_admin" ? parts.blockedDevices : [],
    liveVisitors: role === "super_admin" ? parts.liveVisitors : [],
    systemSettings: role === "super_admin" ? parts.systemSettings : {},
    auditRecent: role === "super_admin" || role === "readonly_admin" ? parts.auditRecent : [],
  };
}

export function adminBlockDevice(args: {
  actorId: number;
  deviceId: string;
  ip?: string | null;
  reason: string;
}): Promise<unknown> {
  return callAdminRpc("admin_block_device", {
    p_actor_id: args.actorId,
    p_device_id: args.deviceId,
    p_ip: args.ip ?? null,
    p_reason: args.reason,
  });
}

export function adminUnblockDevice(args: {
  actorId: number;
  deviceId: string;
  reason: string;
  ip?: string | null;
}): Promise<unknown> {
  return callAdminRpc("admin_unblock_device", {
    p_actor_id: args.actorId,
    p_device_id: args.deviceId,
    p_reason: args.reason,
    p_ip: args.ip ?? null,
  });
}

// ---------------------------------------------------------------------------
// Platform AI configuration keys (owner directive: super-admin only).
// Provider keys/models/persona/tone are PLATFORM settings, never tenant data:
// customers must not write them via the generic settings endpoint, and
// secret-bearing keys must never be echoed back in settings payloads.
// (`assistant_memory` is the customer's OWN memory notes — not platform config.)
// ---------------------------------------------------------------------------

const PLATFORM_AI_EXACT_KEYS = new Set([
  "ai_provider",
  "ai_model",
  "ai_base_url",
  "ai_api_key",
  "openai_key",
  "ai_fallbacks",
  "ai_tone",
  "assistant_name",
  "assistant_persona",
]);

export function isPlatformAiConfigKey(key: string): boolean {
  return PLATFORM_AI_EXACT_KEYS.has(key) || key.startsWith("ai_key_") || key.startsWith("ai_model_");
}

export function isSecretAiSettingKey(key: string): boolean {
  return key.startsWith("ai_key_") || key === "ai_api_key" || key === "openai_key" || key === "ai_fallbacks";
}

/**
 * Filter settings for the browser: secret AI keys are stripped for EVERYONE
 * (super admins manage them via the audited platform-settings API, which
 * returns full values only to super_admin); all other platform AI keys are
 * additionally stripped for non-super roles.
 */
export function stripAiSettings(
  settings: Record<string, string>,
  opts: { superAdmin: boolean }
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(settings)) {
    if (isSecretAiSettingKey(k)) continue;
    if (!opts.superAdmin && isPlatformAiConfigKey(k)) continue;
    out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Server-only AI secrets (owner directive: provider keys NEVER reach the
// website — not the super admin's browser either). Values stay in
// system_settings / env on the server; clients receive "[redacted]" plus
// presence metadata (which keys/providers are configured), and every
// provider-facing operation (test, model import, fallback chain) executes
// server-side against the stored keys.
// ---------------------------------------------------------------------------

const SECRET_SETTING_KEY_RE = /(key|secret|token|password)/i;

export function isClientSecretSettingKey(key: string): boolean {
  return isSecretAiSettingKey(key) || SECRET_SETTING_KEY_RE.test(key);
}

export function redactSystemSettingsForClient(settings: Record<string, string>): {
  settings: Record<string, string>;
  configuredSettingKeys: string[];
} {
  const out: Record<string, string> = {};
  const configuredSettingKeys: string[] = [];
  for (const [k, v] of Object.entries(settings)) {
    if (isClientSecretSettingKey(k)) {
      if (v) configuredSettingKeys.push(k);
      out[k] = "[redacted]";
    } else {
      out[k] = v;
    }
  }
  return { settings: out, configuredSettingKeys };
}

export interface ServerFallbackEntry {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

/** Server-side only: parse the stored fallback chain (contains API keys). */
export function parseFallbackChainServer(raw?: string | null): ServerFallbackEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === "object")
      .map((e) => ({
        provider: String(e.provider || ""),
        baseUrl: String(e.baseUrl || ""),
        apiKey: String(e.apiKey || ""),
        model: String(e.model || ""),
      }))
      .filter((e) => e.provider);
  } catch {
    return [];
  }
}

/** Client-safe chain shape: membership/model only, never key material. */
export function sanitizeFallbackChainForClient(
  chain: ServerFallbackEntry[]
): Array<{ provider: string; baseUrl: string; model: string }> {
  return chain.map(({ provider, baseUrl, model }) => ({ provider, baseUrl, model }));
}

export function upsertFallbackEntry(
  chain: ServerFallbackEntry[],
  entry: ServerFallbackEntry
): ServerFallbackEntry[] {
  return [...chain.filter((f) => f.provider !== entry.provider), entry];
}

export function removeFallbackEntry(
  chain: ServerFallbackEntry[],
  providerId: string
): ServerFallbackEntry[] {
  return chain.filter((f) => f.provider !== providerId);
}

/**
 * Resolve a provider's stored key on the server: platform settings first
 * (per-provider key, primary shared key, key embedded in the stored chain),
 * then the legacy admin-row settings as a migration fallback.
 */
export function resolveStoredProviderKey(
  sys: Record<string, string>,
  providerId: string,
  legacy?: Record<string, string>
): string {
  const fromChain = (raw?: string | null) =>
    parseFallbackChainServer(raw).find((f) => f.provider === providerId && f.apiKey)?.apiKey || "";
  return (
    sys[`ai_key_${providerId}`] ||
    (sys.ai_provider === providerId ? sys.ai_api_key || "" : "") ||
    fromChain(sys.ai_fallbacks) ||
    legacy?.[`ai_key_${providerId}`] ||
    (legacy && legacy.ai_provider === providerId ? legacy.ai_api_key || "" : "") ||
    fromChain(legacy?.ai_fallbacks) ||
    ""
  );
}

/**
 * Deep-redact secret material from audit payloads before they leave the
 * server: secret-named fields, snapshots of secret settings ({key, value}),
 * and apiKeys embedded in JSON-string values (the ai_fallbacks chain).
 */
export function redactSecretMaterial(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.includes("apiKey")) {
      try {
        const parsed = JSON.parse(value) as unknown;
        return JSON.stringify(redactSecretMaterial(parsed));
      } catch {
        return value;
      }
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => redactSecretMaterial(v));
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const snapshotKey = typeof obj.key === "string" ? obj.key : null;
    const snapshotIsSecret = snapshotKey ? isClientSecretSettingKey(snapshotKey) : false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (SECRET_SETTING_KEY_RE.test(k) || (snapshotIsSecret && k === "value")) {
        out[k] = "[redacted]";
      } else {
        out[k] = redactSecretMaterial(v);
      }
    }
    return out;
  }
  return value;
}

export async function getAuditLog(limit = 50): Promise<Array<Record<string, unknown>>> {
  const { data, error } = await requireSupabase()
    .from("audit_log")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return ((data || []) as Array<Record<string, unknown>>).map((row) => ({
    ...row,
    before_data: redactSecretMaterial(row.before_data),
    after_data: redactSecretMaterial(row.after_data),
  }));
}
