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

interface AuthResponse {
  success?: boolean;
  accessToken?: string;
  refreshToken?: string;
  accessExpiresInSec?: number;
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
  const vault = await getSessionVault();
  const data = await postAuth("mobile_login", {
    email,
    password,
    deviceId: getOrCreateDeviceId(),
  });
  storeTokens(data);
  if (data.refreshToken) await vault.setRefreshToken(data.refreshToken);
  return data.user;
}

export async function refreshAccessToken(force = false): Promise<string | null> {
  if (!force && accessToken && accessExpSec > Math.floor(Date.now() / 1000) + 30) {
    return accessToken;
  }
  const vault = await getSessionVault();
  const refreshToken = await vault.getRefreshToken();
  if (!refreshToken) return null;
  try {
    const data = await postAuth("mobile_refresh", {
      refreshToken,
      deviceId: getOrCreateDeviceId(),
    });
    storeTokens(data);
    if (data.refreshToken) await vault.setRefreshToken(data.refreshToken);
    return accessToken;
  } catch {
    accessToken = null;
    accessExpSec = 0;
    return null;
  }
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
    await vault.clearSession();
  }
}
