/**
 * Stable per-browser device id for device-block enforcement (Phase 3.1/F8).
 * Stored in localStorage; generated once per browser profile. Sent with
 * login/register requests and persisted on the user row server-side.
 */
const DEVICE_KEY = "sahby:device-id";

export function getOrCreateDeviceId(): string | null {
  try {
    if (typeof window === "undefined") return null;
    let id = window.localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
      window.localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}
