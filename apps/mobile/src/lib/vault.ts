import { Capacitor } from "@capacitor/core";
import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";

// Session vault (Gate 1 + Gate 2 storage requirements, PR-42 hardening):
// - Refresh token: encrypted at rest in native secure storage
//   (Android Keystore-backed). Never localStorage/IndexedDB.
// - Access token: memory only (session.ts).
// - Offline-queue encryption key: 32 random bytes in the same secure
//   storage on native; memory-only in the browser prototype.
// - The password is NEVER stored anywhere client-side.
//
// FAIL-CLOSED on native (owner review): the plugin is imported
// STATISTICALLY so Vite bundles it provably (no dynamic specifier), and
// getSessionVault() runs a real set/get/remove probe before returning a
// native vault. If anything about native secure storage is unavailable,
// it THROWS — login is refused rather than silently degrading to a
// memory vault that loses the session on restart. The memory vault is
// only for the browser dev preview, never for native builds.

export interface SessionVault {
  kind: "native-secure" | "memory";
  getRefreshToken(): Promise<string | null>;
  setRefreshToken(token: string): Promise<void>;
  clearSession(): Promise<void>;
  getQueueKeyMaterial(): Promise<Uint8Array>;
}

const REFRESH_KEY = "sahby.refreshToken";
const QUEUE_KEY_MATERIAL = "sahby.queueKeyB64";
const PROBE_KEY = "__sahby_vault_probe__";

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

class NativeSecureVault implements SessionVault {
  kind = "native-secure" as const;

  async getRefreshToken(): Promise<string | null> {
    const res = await SecureStoragePlugin.get({ key: REFRESH_KEY });
    return res.value || null;
  }
  async setRefreshToken(token: string): Promise<void> {
    await SecureStoragePlugin.set({ key: REFRESH_KEY, value: token });
  }
  async clearSession(): Promise<void> {
    await SecureStoragePlugin.remove({ key: REFRESH_KEY });
  }
  async getQueueKeyMaterial(): Promise<Uint8Array> {
    const existing = await SecureStoragePlugin.get({ key: QUEUE_KEY_MATERIAL });
    if (existing.value) return b64ToBytes(existing.value);
    const generated = crypto.getRandomValues(new Uint8Array(32));
    await SecureStoragePlugin.set({ key: QUEUE_KEY_MATERIAL, value: bytesToB64(generated) });
    return generated;
  }
}

async function assertNativeVaultWorks(): Promise<void> {
  const probeValue = crypto.randomUUID();
  await SecureStoragePlugin.set({ key: PROBE_KEY, value: probeValue });
  const readBack = await SecureStoragePlugin.get({ key: PROBE_KEY });
  await SecureStoragePlugin.remove({ key: PROBE_KEY }).catch(() => undefined);
  if (readBack.value !== probeValue) {
    throw new Error("secure storage probe mismatch");
  }
}

let cached: Promise<SessionVault> | null = null;

export function getSessionVault(): Promise<SessionVault> {
  if (!cached) {
    cached = (async (): Promise<SessionVault> => {
      if (Capacitor.isNativePlatform()) {
        try {
          await assertNativeVaultWorks();
        } catch {
          cached = null; // allow a later retry to re-probe, but never degrade
          throw new Error(
            "خزنة الجهاز الآمنة (Keystore) غير متاحة على هذا الجهاز — لن يتم تسجيل الدخول بدون تخزين محمي"
          );
        }
        return new NativeSecureVault();
      }
      return new MemoryVault();
    })();
  }
  return cached;
}
