import { API_BASE_URL } from "./config";
import { getOrCreateDeviceId } from "./device";
import { ensureAccessToken, refreshAccessToken } from "./session";

// Central API client for the mobile build (Gate 0/1): every request goes
// to API_BASE_URL with Bearer auth + x-device-id. Cookies are never sent
// cross-origin (credentials omitted); CORS is transport, not auth — the
// server verifies the token + session_version on every request.

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const buildHeaders = async (token: string | null): Promise<Headers> => {
    const h = new Headers(init.headers || {});
    h.set("x-device-id", getOrCreateDeviceId());
    if (!path.startsWith("/api/auth") && token) h.set("Authorization", `Bearer ${token}`);
    return h;
  };

  const token = path.startsWith("/api/auth") ? null : await ensureAccessToken();
  const first = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: await buildHeaders(token),
    credentials: "omit",
  });
  if (first.status === 401 && token && !path.startsWith("/api/auth")) {
    const refreshed = await refreshAccessToken(true);
    if (refreshed) {
      return fetch(`${API_BASE_URL}${path}`, {
        ...init,
        headers: await buildHeaders(refreshed),
        credentials: "omit",
      });
    }
  }
  return first;
}

export async function apiJson<T = Record<string, unknown>>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(path, init);
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    const err = new Error(json.error || `HTTP ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return json;
}
