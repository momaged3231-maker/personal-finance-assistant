import { createHash, randomBytes, randomUUID } from "crypto";
import { requireSupabase } from "./supabase";
import { signValue } from "./cookie-sign";
import { formatMobileAccessPayload } from "./session";

// Mobile session tokens (PR-41 prototype, Gate 1).
//
// Design (owner-approved amendments):
// - Access token: short-lived (15 min), HMAC-signed payload carrying
//   userId + session_version + expiry + device fingerprint. Kept in
//   MEMORY only by the mobile client; verified on every API request
//   exactly like a web cookie (version/block/standing checks in
//   lib/auth.ts requireActiveUser).
// - Refresh token: long-lived opaque secret, presented only to exchange
//   for a new pair. Only its SHA-256 hash is stored server-side.
//   Rotation is atomic per-use: each refresh token is single-use; its
//   successor belongs to the same family. Presenting an already-rotated
//   token = reuse (possible theft) -> whole family revoked.
// - Per-device sessions: logout/rotation affects ONE device row; web
//   cookies are untouched. A global password change bumps
//   session_version, which fails both access verification and refresh
//   (row's token_version no longer matches the user row) — by design.
// - The password is never stored client-side; nothing secret ships in
//   the APK. Client-side long-term storage (refresh token) belongs in
//   Android-Keystore-backed encrypted storage (see apps/mobile vault).

export const MOBILE_ACCESS_TTL_SEC = 15 * 60;
export const MOBILE_REFRESH_TTL_DAYS = 30;

export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function issueAccessToken(
  userId: number,
  sessionVersion: number,
  deviceFingerprintHex: string | null,
  nowSec: number = Math.floor(Date.now() / 1000)
): string {
  const exp = nowSec + MOBILE_ACCESS_TTL_SEC;
  return signValue(formatMobileAccessPayload(userId, sessionVersion, exp, deviceFingerprintHex));
}

export type RotationDecision = "missing" | "reuse" | "expired" | "rotate";

export function decideRotation(
  row: { revoked_at: string | null; expires_at: string } | null,
  now: Date = new Date()
): RotationDecision {
  if (!row) return "missing";
  if (row.revoked_at) return "reuse";
  if (new Date(row.expires_at).getTime() <= now.getTime()) return "expired";
  return "rotate";
}

export interface MobileTokenPair {
  accessToken: string;
  refreshToken: string;
  accessExpiresInSec: number;
  sessionId: number;
  familyId: string;
}

function newRefreshToken(): string {
  return randomBytes(32).toString("base64url");
}

function refreshExpiryIso(): string {
  return new Date(Date.now() + MOBILE_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

export async function createMobileSession(
  userId: number,
  sessionVersion: number,
  deviceId: string,
  deviceFingerprintHex: string | null
): Promise<MobileTokenPair> {
  const client = requireSupabase();
  const refreshToken = newRefreshToken();
  const familyId = randomUUID();
  const { data, error } = await client
    .from("mobile_sessions")
    .insert({
      user_id: userId,
      device_id: deviceId.slice(0, 128),
      family_id: familyId,
      refresh_token_hash: hashRefreshToken(refreshToken),
      session_version: sessionVersion,
      expires_at: refreshExpiryIso(),
    })
    .select("id")
    .single();
  if (error || !data) throw error || new Error("mobile session create failed");
  return {
    accessToken: issueAccessToken(userId, sessionVersion, deviceFingerprintHex),
    refreshToken,
    accessExpiresInSec: MOBILE_ACCESS_TTL_SEC,
    sessionId: Number((data as { id: number }).id),
    familyId,
  };
}

export async function rotateMobileSession(
  refreshToken: string,
  deviceFingerprintHex: string | null
): Promise<MobileTokenPair | null> {
  const client = requireSupabase();
  const hash = hashRefreshToken(refreshToken);
  const { data: row, error } = await client
    .from("mobile_sessions")
    .select("*")
    .eq("refresh_token_hash", hash)
    .maybeSingle();
  if (error) throw error;

  const decision = decideRotation(row as { revoked_at: string | null; expires_at: string } | null);
  if (decision === "missing") return null;
  if (decision === "reuse") {
    // A rotated/revoked token was presented again: assume theft, kill
    // the whole family (every device session derived from this login).
    console.error(
      JSON.stringify({
        event: "mobile_refresh_reuse_detected",
        familyId: (row as { family_id?: string }).family_id || null,
      })
    );
    await client
      .from("mobile_sessions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("family_id", (row as { family_id: string }).family_id)
      .is("revoked_at", null);
    return null;
  }
  if (decision === "expired") {
    await client
      .from("mobile_sessions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", (row as { id: number }).id);
    return null;
  }

  const existing = row as {
    id: number;
    user_id: number;
    device_id: string | null;
    family_id: string;
    session_version: number;
  };

  // Global invalidation (password change / logout-all / block) rides the
  // existing session_version: a bumped version kills refresh too.
  const { data: userRow, error: userErr } = await client
    .from("users")
    .select("id, session_version")
    .eq("id", existing.user_id)
    .maybeSingle();
  if (userErr) throw userErr;
  const currentVersion = Number((userRow as { session_version?: number } | null)?.session_version ?? 0);
  if (!userRow || currentVersion !== existing.session_version) {
    await client
      .from("mobile_sessions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", existing.id);
    return null;
  }

  const nextRefresh = newRefreshToken();
  const { data: inserted, error: insErr } = await client
    .from("mobile_sessions")
    .insert({
      user_id: existing.user_id,
      device_id: existing.device_id,
      family_id: existing.family_id,
      refresh_token_hash: hashRefreshToken(nextRefresh),
      session_version: existing.session_version,
      expires_at: refreshExpiryIso(),
    })
    .select("id")
    .single();
  if (insErr || !inserted) throw insErr || new Error("mobile session rotate insert failed");
  const newId = Number((inserted as { id: number }).id);

  await client
    .from("mobile_sessions")
    .update({
      revoked_at: new Date().toISOString(),
      replaced_by_id: newId,
      last_used_at: new Date().toISOString(),
    })
    .eq("id", existing.id);

  return {
    accessToken: issueAccessToken(existing.user_id, existing.session_version, deviceFingerprintHex),
    refreshToken: nextRefresh,
    accessExpiresInSec: MOBILE_ACCESS_TTL_SEC,
    sessionId: newId,
    familyId: existing.family_id,
  };
}

/** Single-device logout: revoke only the presented refresh token's row. */
export async function revokeMobileSession(refreshToken: string): Promise<void> {
  const client = requireSupabase();
  await client
    .from("mobile_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("refresh_token_hash", hashRefreshToken(refreshToken))
    .is("revoked_at", null);
}

export async function revokeAllMobileSessions(userId: number): Promise<void> {
  const client = requireSupabase();
  await client
    .from("mobile_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("user_id", userId)
    .is("revoked_at", null);
}
