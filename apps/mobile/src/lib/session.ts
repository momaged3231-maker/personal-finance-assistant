import { API_BASE_URL } from "./config";
import { getOrCreateDeviceId } from "./device";
import { getSessionVault } from "./vault";

// Mobile session manager (Gate 1):
// - Access token lives in MEMORY only (15-min TTL from the server).
// - Refresh token lives in the vault (Keystore-backed on native) and is
//   rotated on every use; the server detects reuse and revokes the family.
// - On 401, api.ts forces one refresh + retry before surfacing failure.

let accessToken: string | null = null;
let accessExpSec = 0;
let currentUserId: number | null = null;

/** Single-flight guard: concurrent callers share ONE in-flight promise,
 *  so parallel API calls can never race the same refresh token twice. */
export function singleFlight<T>(run: () => Promise<T>, holder: { current: Promise<T> | null }): Promise<T> {
  if (holder.current) return holder.current;
  const p = run().finally(() => {
    if (holder.current === p) holder.current = null;
  });
  holder.current = p;
  return p;
}
const refreshHolder: { current: Promise<string | null> | null } = { current: null };

export function getCurrentUserId(): number | null {
  return currentUserId;
}

interface AuthResponse {
  success?: boolean;
  accessToken?: string;
  refreshToken?: string;
  accessExpiresInSec?: number;
  userId?: number;
  user?: { id?: number; name?: string; email?: string };
  error?: string;
}

async function postAuth(action: string, body: Record<string, unknown>): Promise<AuthResponse> {
  const res = await fetch(`${API_BASE_URL}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-device-id": getOrCreateDeviceId() },
    body: JSON.stringify({ action, ...body }),
  });
  const json = (await res.json().catch(() => ({}))) as AuthResponse;
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

function storeTokens(data: AuthResponse): void {
  accessToken = data.accessToken || null;
  accessExpSec = Math.floor(Date.now() / 1000) + (data.accessExpiresInSec || 900);
}

export function getAccessTokenMemory(): string | null {
  return accessToken;
}

export async function loginWithPassword(email: string, password: string): Promise<AuthResponse["user"]> {
  // Fail-closed vault BEFORE any credential leaves the device (Gate 1):
  // on native, if Keystore-backed storage is unavailable we refuse to log
  // in rather than pretending a session persists.
  const vault = await getSessionVault();
  const data = await postAuth("mobile_login", {
    email,
    password,
    deviceId: getOrCreateDeviceId(),
  });
  storeTokens(data);
  if (data.user?.id != null) currentUserId = data.user.id;
  if (data.refreshToken) await vault.setRefreshToken(data.refreshToken);
  return data.user;
}

export async function refreshAccessToken(force = false): Promise<string | null> {
  if (!force && accessToken && accessExpSec > Math.floor(Date.now() / 1000) + 30) {
    return accessToken;
  }
  return singleFlight(async () => {
    const vault = await getSessionVault();
    const refreshToken = await vault.getRefreshToken();
    if (!refreshToken) return null;
    try {
      const data = await postAuth("mobile_refresh", {
        refreshToken,
        deviceId: getOrCreateDeviceId(),
      });
      storeTokens(data);
      if (data.userId != null) currentUserId = data.userId;
      else if (data.user?.id != null) currentUserId = data.user.id;
      if (data.refreshToken) await vault.setRefreshToken(data.refreshToken);
      return accessToken;
    } catch {
      accessToken = null;
      accessExpSec = 0;
      return null;
    }
  }, refreshHolder);
}

export async function ensureAccessToken(): Promise<string | null> {
  return refreshAccessToken(false);
}

export async function logoutMobile(): Promise<void> {
  const vault = await getSessionVault();
  const refreshToken = await vault.getRefreshToken();
  try {
    if (refreshToken) {
      await postAuth("mobile_logout", { refreshToken }).catch(() => undefined);
    }
  } finally {
    accessToken = null;
    accessExpSec = 0;
    currentUserId = null;
    // NOTE: the encrypted offline queue is intentionally NOT cleared on
    // logout — entries stay sealed under their owner's identity and can
    // only sync when that same user signs back in (Gate 2 isolation).
    await vault.clearSession();
  }
}
