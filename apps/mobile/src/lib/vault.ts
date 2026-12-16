import { Capacitor } from "@capacitor/core";

// Session vault (Gate 1 + Gate 2 storage requirements):
// - Refresh token: encrypted at rest in native secure storage
//   (Android Keystore-backed plugin). Never localStorage/IndexedDB.
// - Access token: memory only (session.ts).
// - Offline-queue encryption key: 32 random bytes stored in the same
//   secure storage on native; memory-only in the browser prototype.
// - The password is NEVER stored anywhere client-side.
//
// The secure-storage plugin is loaded dynamically so the browser dev
// preview (and the web bundle scan) never depends on native-only code.

export interface SessionVault {
  kind: "native-secure" | "memory";
  getRefreshToken(): Promise<string | null>;
  setRefreshToken(token: string): Promise<void>;
  clearSession(): Promise<void>;
  getQueueKeyMaterial(): Promise<Uint8Array>;
}

const REFRESH_KEY = "sahby.refreshToken";
const QUEUE_KEY_MATERIAL = "sahby.queueKeyB64";

function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  bytes.forEach((b) => {
    s += String.fromCharCode(b);
  });
  return btoa(s);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

class MemoryVault implements SessionVault {
  kind = "memory" as const;
  private refreshToken: string | null = null;
  private queueKey: Uint8Array | null = null;

  async getRefreshToken(): Promise<string | null> {
    return this.refreshToken;
  }
  async setRefreshToken(token: string): Promise<void> {
    this.refreshToken = token;
  }
  async clearSession(): Promise<void> {
    this.refreshToken = null;
  }
  async getQueueKeyMaterial(): Promise<Uint8Array> {
    if (!this.queueKey) this.queueKey = crypto.getRandomValues(new Uint8Array(32));
    return this.queueKey;
  }
}

interface SecureStoragePluginLike {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}

class NativeSecureVault implements SessionVault {
  kind = "native-secure" as const;
  constructor(private plugin: SecureStoragePluginLike) {}

  async getRefreshToken(): Promise<string | null> {
    const res = await this.plugin.get({ key: REFRESH_KEY });
    return res.value || null;
  }
  async setRefreshToken(token: string): Promise<void> {
    await this.plugin.set({ key: REFRESH_KEY, value: token });
  }
  async clearSession(): Promise<void> {
    await this.plugin.remove({ key: REFRESH_KEY });
  }
  async getQueueKeyMaterial(): Promise<Uint8Array> {
    const existing = await this.plugin.get({ key: QUEUE_KEY_MATERIAL });
    if (existing.value) return b64ToBytes(existing.value);
    const generated = crypto.getRandomValues(new Uint8Array(32));
    await this.plugin.set({ key: QUEUE_KEY_MATERIAL, value: bytesToB64(generated) });
    return generated;
  }
}

let cached: Promise<SessionVault> | null = null;

export function getSessionVault(): Promise<SessionVault> {
  if (!cached) {
    cached = (async () => {
      if (Capacitor.isNativePlatform()) {
        try {
          const specifier = "capacitor-secure-storage-plugin";
          const mod = (await import(/* @vite-ignore */ specifier)) as {
            SecureStoragePlugin?: SecureStoragePluginLike;
          };
          if (mod.SecureStoragePlugin) return new NativeSecureVault(mod.SecureStoragePlugin);
        } catch {
          console.warn("secure-storage plugin unavailable — falling back to memory vault (prototype only)");
        }
      }
      return new MemoryVault();
    })();
  }
  return cached;
}
