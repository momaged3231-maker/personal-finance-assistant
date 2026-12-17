// Stable per-install device identifier (NOT a secret). Sent as
// x-device-id so the server can bind/enforce device blocks exactly like
// the web client does. Survives app restarts via localStorage.
const KEY = "sahby:device-id";
let memoryId: string | null = null;

export function getOrCreateDeviceId(): string {
  if (memoryId) return memoryId;
  try {
    const existing = window.localStorage.getItem(KEY);
    if (existing) {
      memoryId = existing;
      return existing;
    }
    const id = crypto.randomUUID();
    window.localStorage.setItem(KEY, id);
    memoryId = id;
    return id;
  } catch {
    memoryId = crypto.randomUUID();
    return memoryId;
  }
}
