// Encrypted offline queue for assistant confirmAction requests (Gate 2).
//
// Scope is DELIBERATELY narrow: only financial confirmations queue offline
// (never plain chat messages). Properties:
// - Payloads are AES-GCM encrypted at rest; storage holds ciphertext only.
//   The key material comes from the session vault (Keystore-backed native).
// - The SAME idempotencyKey is retained across retries, so a lost response
//   (server processed, reply never arrived) replays into the server-side
//   dedupe instead of double-posting the ledger entry.
// - Sync obtains a fresh access token via the injected getter before each
//   send and attaches Bearer + x-device-id (api.ts does this centrally).
// - FIFO, stop-on-first-failure (entries stay queued for the next sync).

export interface QueueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PendingConfirmDeps {
  storage: QueueStorage;
  getKeyMaterial: () => Promise<Uint8Array>;
}

export interface StoredPendingConfirm {
  id: string;
  idempotencyKey: string;
  ivB64: string;
  ciphertextB64: string;
  createdAt: number;
  actionType: string;
}

const QUEUE_KEY = "sahby:pending-confirms-v1";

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

async function importKey(material: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", material as BufferSource, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

function readEntries(storage: QueueStorage): StoredPendingConfirm[] {
  try {
    const raw = storage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredPendingConfirm[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeEntries(storage: QueueStorage, entries: StoredPendingConfirm[]): void {
  storage.setItem(QUEUE_KEY, JSON.stringify(entries));
}

export async function encryptConfirmAction(
  action: Record<string, unknown>,
  keyMaterial: Uint8Array
): Promise<StoredPendingConfirm> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await importKey(keyMaterial);
  const plaintext = new TextEncoder().encode(JSON.stringify(action));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, plaintext as BufferSource)
  );
  return {
    id: `pc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    idempotencyKey: String(action.idempotencyKey || ""),
    ivB64: bytesToB64(iv),
    ciphertextB64: bytesToB64(ciphertext),
    createdAt: Date.now(),
    actionType: String(action.type || ""),
  };
}

export async function decryptConfirmAction(
  entry: StoredPendingConfirm,
  keyMaterial: Uint8Array
): Promise<Record<string, unknown>> {
  const key = await importKey(keyMaterial);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(entry.ivB64) as BufferSource },
    key,
    b64ToBytes(entry.ciphertextB64) as BufferSource
  );
  return JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>;
}

/** Encrypt + persist one confirmAction. Returns its idempotencyKey. */
export async function enqueueConfirmAction(
  action: Record<string, unknown>,
  deps: PendingConfirmDeps
): Promise<string> {
  const withKey =
    typeof action.idempotencyKey === "string" && action.idempotencyKey
      ? action
      : { ...action, idempotencyKey: `mobile-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` };
  const keyMaterial = await deps.getKeyMaterial();
  const entry = await encryptConfirmAction(withKey, keyMaterial);
  const entries = readEntries(deps.storage);
  entries.push(entry);
  writeEntries(deps.storage, entries);
  return entry.idempotencyKey;
}

export function listPendingConfirms(storage: QueueStorage): StoredPendingConfirm[] {
  return readEntries(storage);
}

export interface SyncResult {
  syncedIdempotencyKeys: string[];
  remaining: number;
  stoppedAtIdempotencyKey: string | null;
}

/**
 * Replay queued confirmations FIFO. postConfirm must send with a FRESH
 * access token (the caller wires session.ensureAccessToken). A 200 from
 * the server — including its idempotent dedupe reply — removes the entry.
 * Network errors / 401 / 409 stop the drain and keep entries for retry.
 */
export async function syncPendingConfirms(
  deps: PendingConfirmDeps & {
    postConfirm: (action: Record<string, unknown>) => Promise<{ ok: boolean; status: number }>;
  }
): Promise<SyncResult> {
  const entries = readEntries(deps.storage);
  const synced: string[] = [];
  let stoppedAt: string | null = null;
  const keyMaterial = entries.length ? await deps.getKeyMaterial() : null;

  for (const entry of entries) {
    if (!keyMaterial) break;
    let action: Record<string, unknown>;
    try {
      action = await decryptConfirmAction(entry, keyMaterial);
    } catch {
      stoppedAt = entry.idempotencyKey;
      break;
    }
    let res: { ok: boolean; status: number };
    try {
      res = await deps.postConfirm(action);
    } catch {
      stoppedAt = entry.idempotencyKey;
      break;
    }
    if (!res.ok) {
      stoppedAt = entry.idempotencyKey;
      break;
    }
    synced.push(entry.idempotencyKey);
    writeEntries(
      deps.storage,
      readEntries(deps.storage).filter((e) => e.id !== entry.id)
    );
  }

  return {
    syncedIdempotencyKeys: synced,
    remaining: readEntries(deps.storage).length,
    stoppedAtIdempotencyKey: stoppedAt,
  };
}
