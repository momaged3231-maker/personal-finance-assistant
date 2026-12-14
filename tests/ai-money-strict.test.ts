import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { parseActionReply, type Account } from "../lib/ai";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const accounts: Account[] = [
  { id: 1, name: "الكاش", opening_balance: 0, balance: 0, created_at: "" },
  { id: 2, name: "البنك", opening_balance: 0, balance: 0, created_at: "" },
];

test("AI action with >2dp EGP is REJECTED, not rounded (reviewer staging case)", () => {
  const reply =
    'تمام\nACTION_JSON:{"type":"expense","amountEgp":10.005,"description":"قهوة","category":"طعام ومشروبات"}';
  const res = parseActionReply(reply, accounts, "fallback");
  assert.equal(res.action, undefined);
  assert.equal(res.text.includes("منزلتين"), true);
  // Raw ACTION_JSON must never be echoed back as the reply text.
  assert.equal(res.text.includes("ACTION_JSON"), false);
});

test("AI action with exact 1500 EGP converts to exactly 150,000 piastres", () => {
  const reply =
    'تمام\nACTION_JSON:{"type":"expense","amountEgp":1500,"description":"عشاء","category":"طعام ومشروبات"}';
  const res = parseActionReply(reply, accounts, "fallback");
  assert.ok(res.action);
  assert.equal(res.action.amount, 150_000);
  assert.equal(res.action.amountEgp, 1500);
});

test("AI action with 19.99 EGP converts to exactly 1,999 piastres", () => {
  const reply =
    'تمام\nACTION_JSON:{"type":"income","amountEgp":19.99,"description":"بقشيش","category":"دخل إضافي"}';
  const res = parseActionReply(reply, accounts, "fallback");
  assert.ok(res.action);
  assert.equal(res.action.amount, 1_999);
});

test("regression: no loose (rounding) EGP->piastres conversions remain on write paths", () => {
  const ai = readFileSync(join(root, "lib/ai/actions.ts"), "utf8");
  assert.equal(/\begpToPiastres\(/.test(ai), false, "action builders must use egpToPiastresForAction (strict) everywhere");
  assert.equal(ai.includes("egpToPiastresStrict"), true);
  assert.equal(ai.includes("function egpToPiastresForAction"), true);

  const finance = readFileSync(join(root, "lib/finance.ts"), "utf8");
  assert.equal(finance.includes("egpToPiastresStrict(amountEgp)"), true, "parseBankNotification must be strict");
});
