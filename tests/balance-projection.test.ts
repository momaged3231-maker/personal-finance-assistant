import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { classifyIntent } from "../lib/ai/intents/classify";
import { handleBalanceProjectionIntent } from "../lib/ai/intents/projection";
import { formatEgp, type Account } from "../lib/finance";
import { normalizeArabic } from "../lib/ai/text";
import type { LocalParserContext } from "../lib/ai/intents/shared";

const root = process.cwd();
const acc = (id: number, name: string, balance: number): Account =>
  ({ id, name, balance, opening_balance: 0, user_id: 1, created_at: "" }) as Account;

function ctxFor(segment: string, accounts: Account[]): LocalParserContext {
  const query = normalizeArabic(segment.trim());
  return {
    rawQuery: segment.trim(),
    query,
    accounts,
    cashAcc: accounts.find((a) => a.name.includes("كاش") && !a.name.includes("فودافون")) || accounts[0],
    bankAcc: accounts.find((a) => a.name.includes("بنك")) || accounts[1],
    vfAcc: accounts.find((a) => a.name.includes("فودافون")) || accounts[2],
    hasRecurrenceHint: /كل\s*شهر|شهري|شهرية|دورية/i.test(query),
    userId: 1,
  };
}

test("spec table: hypotheticals classify as balance_projection, real bookings stay actions", () => {
  const cases: Array<[string, string]> = [
    ["لو سحبت 100 من فودافون كاش هيفضل كام؟", "balance_projection"],
    ["لو حولت 500 للبنك هيتبقى كام في الكاش؟", "balance_projection"],
    ["لو دفعت 200 من الكاش رصيدي هيبقى كام؟", "balance_projection"],
    ["بعد ما أدفع 300 هيفضل معايا كام؟", "balance_projection"],
    ["هبقى معايا كام بعد سحب 100 جنيه؟", "balance_projection"],
    ["سجل إني سحبت 100 من المحفظة", "expense"],
    ["سحبت 100 وسجلها مصروف", "expense"],
    ["كام رصيدي في فودافون كاش؟", "query"],
    // Politeness لو must not hijack a real booking request:
    ["لو سمحت سجل مصروف 200 جنيه", "expense"],
  ];
  for (const [segment, intent] of cases) {
    assert.equal(classifyIntent(segment).intent, intent, segment);
  }
});

test("owner scenario: 2000 Vodafone balance, hypothetical 100 withdrawal -> 1900, NO action/card", async () => {
  const accounts = [acc(1, "الكاش", 50_000), acc(2, "البنك", 0), acc(3, "فودافون كاش", 200_000)];
  const r = await handleBalanceProjectionIntent(
    ctxFor("لو سحبت 100 جنيه من فودافون كاش هيفضل معايا كام؟", accounts)
  );
  assert.ok(r, "projection handler answers");
  assert.equal(r.action, undefined, "no confirmation card");
  assert.equal(r.actions, undefined);
  assert.match(r.text, new RegExp(formatEgp(200_000).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(r.text, new RegExp(formatEgp(190_000).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(r.text, /قبل رسوم السحب/);
  assert.match(r.text, /مسجلتش أي عملية/);
});

test("projection: transfer-out and inbound directions, missing amount asks", async () => {
  const accounts = [acc(1, "الكاش", 100_000), acc(2, "البنك", 0), acc(3, "فودافون كاش", 0)];

  const out = await handleBalanceProjectionIntent(
    ctxFor("لو حولت 500 للبنك هيتبقى كام في الكاش؟", accounts)
  );
  assert.ok(out?.text.includes(formatEgp(50_000)), "cash 1000 - 500 = 500");

  const inbound = await handleBalanceProjectionIntent(
    ctxFor("لو قبضت 300 هيبقى معايا كام؟", accounts)
  );
  assert.ok(inbound?.text.includes(formatEgp(130_000)), "cash 1000 + 300 = 1300");

  const noAmount = await handleBalanceProjectionIntent(
    ctxFor("لو سحبت من فودافون هيفضل معايا كام؟", accounts)
  );
  assert.ok(noAmount?.text.includes("قولي المبلغ"), "asks for the amount instead of guessing");
  assert.equal(noAmount?.action, undefined);
});

test("wiring: projection runs first; money handler defers to it", () => {
  const orchestrator = readFileSync(join(root, "lib/ai/local-parser.ts"), "utf8");
  const projIdx = orchestrator.indexOf("handleBalanceProjectionIntent,");
  const gamIdx = orchestrator.indexOf("handleGamEyaIntent,");
  assert.equal(projIdx > 0 && gamIdx > projIdx, true, "projection precedes all booking handlers");

  const money = readFileSync(join(root, "lib/ai/intents/money.ts"), "utf8");
  assert.equal(money.includes('"balance_projection"'), true, "money handler yields to projection");
});
