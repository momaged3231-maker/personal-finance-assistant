import test from "node:test";
import assert from "node:assert/strict";

import {
  enqueueConfirmAction,
  decryptConfirmAction,
  encryptConfirmAction,
  listPendingConfirms,
  syncPendingConfirms,
  type QueueStorage,
} from "../apps/mobile/src/lib/offlineQueue";

function memoryStorage(): QueueStorage & { dump: () => string } {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    dump: () => [...map.values()].join("\n"),
  };
}

// Fixed TEST-ONLY key material (never used outside unit tests).
const TEST_KEY = new Uint8Array(32).fill(7);
const deps = (storage: QueueStorage, ownerUserId = "user-a") => ({
  storage,
  getKeyMaterial: async () => TEST_KEY,
  ownerUserId,
});

const ACTION = {
  type: "expense",
  amount: 50000,
  amountEgp: 500,
  description: "بنزين",
  category: "مواصلات",
  accountId: 1,
  accountName: "الكاش",
  idempotencyKey: "mobile-test-key-1",
};

test("encrypt/decrypt roundtrip preserves the confirm payload", async () => {
  const entry = await encryptConfirmAction(ACTION, TEST_KEY, "user-a");
  const back = await decryptConfirmAction(entry, TEST_KEY);
  assert.deepEqual(back, ACTION);
  assert.equal(entry.idempotencyKey, "mobile-test-key-1");
});

test("at-rest storage holds ciphertext only (no plaintext payload)", async () => {
  const storage = memoryStorage();
  await enqueueConfirmAction(ACTION, deps(storage));
  const raw = storage.dump();
  assert.equal(raw.includes("بنزين"), false, "description not stored in plaintext");
  assert.equal(raw.includes("confirmAction"), false, "no plaintext JSON keys");
  assert.equal(listPendingConfirms(storage).length, 1);
});

test("enqueue assigns an idempotency key when absent and keeps it stable", async () => {
  const storage = memoryStorage();
  const { idempotencyKey } = ACTION as { idempotencyKey?: string };
  void idempotencyKey;
  const withoutKey: Record<string, unknown> = { ...ACTION };
  delete withoutKey.idempotencyKey;
  const assigned = await enqueueConfirmAction(withoutKey, deps(storage));
  assert.ok(assigned.startsWith("mobile-"), "stable key assigned at enqueue time");
  const back = await decryptConfirmAction(listPendingConfirms(storage)[0], TEST_KEY);
  assert.equal(back.idempotencyKey, assigned, "same key survives decryption for replay");
});

test("sync drains FIFO and removes synced entries", async () => {
  const storage = memoryStorage();
  await enqueueConfirmAction(ACTION, deps(storage));
  await enqueueConfirmAction({ ...ACTION, idempotencyKey: "mobile-test-key-2", amount: 1000 }, deps(storage));
  const sent: string[] = [];
  const result = await syncPendingConfirms({
    ...deps(storage),
    postConfirm: async (action) => {
      sent.push(String(action.idempotencyKey));
      return { ok: true, status: 200 };
    },
  });
  assert.deepEqual(sent, ["mobile-test-key-1", "mobile-test-key-2"], "FIFO order");
  assert.deepEqual(result.syncedIdempotencyKeys, ["mobile-test-key-1", "mobile-test-key-2"]);
  assert.equal(result.remaining, 0);
  assert.equal(listPendingConfirms(storage).length, 0);
});

test("lost response: replay hits server dedupe, ledger written exactly once", async () => {
  const storage = memoryStorage();
  await enqueueConfirmAction(ACTION, deps(storage));

  // Simulated server honoring the idempotency contract: first delivery is
  // processed but the response is lost (client sees a network failure).
  const ledger = new Map<string, number>();
  let deliveries = 0;
  const flakyPost = async (action: Record<string, unknown>) => {
    const key = String(action.idempotencyKey);
    deliveries += 1;
    if (!ledger.has(key)) ledger.set(key, 1); // processed server-side
    if (deliveries === 1) throw new TypeError("network lost after processing");
    return { ok: true, status: 200 }; // dedupe reply on replay
  };

  const first = await syncPendingConfirms({ ...deps(storage), postConfirm: flakyPost });
  assert.equal(first.remaining, 1, "entry kept after lost response");
  assert.equal(ledger.size, 1);

  const second = await syncPendingConfirms({ ...deps(storage), postConfirm: flakyPost });
  assert.equal(second.remaining, 0);
  assert.equal(ledger.size, 1, "exactly one ledger write despite two deliveries");
  assert.equal(deliveries, 2);
});

test("Gate 2 mandatory: A queues → logout → B syncs sends ZERO of A's entries", async () => {
  const storage = memoryStorage();
  await enqueueConfirmAction(ACTION, deps(storage, "user-a"));

  const sentAsB: string[] = [];
  const asB = await syncPendingConfirms({
    ...deps(storage, "user-b"),
    postConfirm: async (action) => {
      sentAsB.push(String(action.idempotencyKey));
      return { ok: true, status: 200 };
    },
  });
  assert.deepEqual(sentAsB, [], "nothing of A's queue is sent under B's session");
  assert.equal(asB.skippedOtherOwner, 1);
  assert.equal(asB.remaining, 1, "A's entry preserved untouched across account switch");
  assert.equal(listPendingConfirms(storage)[0]?.ownerUserId, "user-a");

  const sentAsA: string[] = [];
  const asA = await syncPendingConfirms({
    ...deps(storage, "user-a"),
    postConfirm: async (action) => {
      sentAsA.push(String(action.idempotencyKey));
      return { ok: true, status: 200 };
    },
  });
  assert.deepEqual(sentAsA, ["mobile-test-key-1"], "A's entry syncs only under A");
  assert.equal(asA.remaining, 0);
});

test("enqueue without an owner identity fails closed", async () => {
  const storage = memoryStorage();
  await assert.rejects(
    () => enqueueConfirmAction(ACTION, deps(storage, "")),
    /ownerUserId/
  );
  assert.equal(listPendingConfirms(storage).length, 0, "nothing queued unowned");
});

test("server rejection (409) stops the drain and keeps the entry", async () => {
  const storage = memoryStorage();
  await enqueueConfirmAction(ACTION, deps(storage));
  const result = await syncPendingConfirms({
    ...deps(storage),
    postConfirm: async () => ({ ok: false, status: 409 }),
  });
  assert.equal(result.remaining, 1);
  assert.equal(result.stoppedAtIdempotencyKey, "mobile-test-key-1");
  assert.deepEqual(result.syncedIdempotencyKeys, []);
});
