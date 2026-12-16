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

// Rotation decisions are made INSIDE the rotate_mobile_session RPC
// (single transaction, FOR UPDATE row lock) — never by read-then-write
// here (PR-41 review: two concurrent refreshes with the same token could
// both read "valid" and mint two live successors). The RPC returns:
//   rotate | missing | reuse | expired | device_mismatch | version_mismatch
// On "reuse" the RPC revokes the whole family atomically.

export interface MobileTokenPair {
  accessToken: string;
  refreshToken: string;
  accessExpiresInSec: number;
  sessionId: number;
  familyId: string;
  userId: number;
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
    userId,
  };
}

export async function rotateMobileSession(
  refreshToken: string,
  presentedDeviceId: string | null,
  deviceFingerprintHex: string | null
): Promise<MobileTokenPair | null> {
  const client = requireSupabase();
  const nextRefresh = newRefreshToken();
  // Atomic rotation in ONE Postgres transaction (rotate_mobile_session):
  // row-locked read -> device/session_version checks -> insert successor
  // -> revoke predecessor. Concurrent refreshes with the same token
  // serialize on the row lock; the loser sees revoked_at set and the RPC
  // returns "reuse", revoking the family. Exactly one successor branch
  // can ever be minted from a given refresh token.
  const { data, error } = await client.rpc("rotate_mobile_session", {
    p_old_hash: hashRefreshToken(refreshToken),
    p_new_hash: hashRefreshToken(nextRefresh),
    p_new_expires: refreshExpiryIso(),
    p_presented_device_id: presentedDeviceId,
  });
  if (error) throw error;
  const row = (Array.isArray(data) ? data[0] : data) as {
    decision?: string;
    user_id?: number;
    family_id?: string;
    session_version?: number;
    new_id?: number | null;
  } | null;
  if (!row || !row.decision) return null;
  if (row.decision === "reuse") {
    console.error(
      JSON.stringify({ event: "mobile_refresh_reuse_detected", familyId: row.family_id || null })
    );
    return null;
  }
  if (row.decision !== "rotate" || !row.new_id) {
    // expired | device_mismatch | version_mismatch | missing: refuse
    // without minting anything. The RPC already handled revocation for
    // expired/version cases; device mismatch leaves the row untouched
    // (a stolen token probe must not lock out the legitimate device).
    return null;
  }
  return {
    accessToken: issueAccessToken(Number(row.user_id), Number(row.session_version), deviceFingerprintHex),
    refreshToken: nextRefresh,
    accessExpiresInSec: MOBILE_ACCESS_TTL_SEC,
    sessionId: Number(row.new_id),
    familyId: String(row.family_id),
    userId: Number(row.user_id),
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
