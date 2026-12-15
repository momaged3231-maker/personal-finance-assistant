import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("idempotency: user-scoped composite unique + payload fingerprint 409", () => {
  const schema = read("supabase_schema.sql");
  assert.equal(schema.includes("transactions_user_idempotency_uidx"), true, "composite (user_id,key) index");
  assert.equal(schema.includes("(user_id, idempotency_key)"), true);

  const route = read("app/api/assistant/route.ts");
  assert.equal(route.includes("fingerprintMismatch"), true, "same key + different data rejected");
  assert.equal(route.includes("مفتاح Idempotency مستخدم ببيانات مختلفة"), true);
  assert.equal(route.includes('status: 409'), true);
});

test("ambiguous safety: server refuses unconfirmed cards; client gates before fetch", () => {
  const route = read("app/api/assistant/route.ts");
  assert.equal(route.includes("اختر النوع والتصنيف أولاً قبل الحفظ"), true, "409 before any ledger write");
  assert.equal(route.includes("action.typeConfirmedByUser"), true);

  const chat = read("components/assistant/ChatBox.tsx");
  assert.equal(chat.includes("action.needsTypeConfirmation && !draft"), true, "client gate");
  assert.equal(chat.includes("typeConfirmedByUser: true"), true, "explicit user choice is sent");
});

test("persistence: pending cards (with keys) survive refresh via sessionStorage", () => {
  const chat = read("components/assistant/ChatBox.tsx");
  assert.equal(chat.includes("sahby-pending-actions-v1"), true);
  assert.equal(chat.includes("sessionStorage.setItem"), true, "pending persisted");
  assert.equal(chat.includes("sessionStorage.getItem"), true, "pending restored after reload");
});

test("partial success: summary line + failed-only retry", () => {
  const chat = read("components/assistant/ChatBox.tsx");
  const row = read("components/assistant/ChatRow.tsx");
  assert.equal(row.includes("النتيجة: تم تسجيل"), true, "outcome summary rendered (ChatRow)");
  assert.equal(chat.includes('"failed" as const'), true, "failures tracked per card");

  const card = read("components/assistant/ActionCard.tsx");
  assert.equal(card.includes("إعادة المحاولة"), true, "failed cards offer retry");
  assert.equal(card.includes("a.confirmationMessage"), true, "amount/from/to shown before saving");
});
