import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { classifyIntent, resolveTransferAccounts } from "../lib/ai/intents/classify";
import { executePlannedRequests } from "../lib/ai/intents/planner";
import { splitAssistantRequests } from "../lib/ai/actions";

const root = process.cwd();
const acc = (id: number, name: string) => ({ id, name });

test("owner scenario: 3 independent requests split cleanly", () => {
  const segments = splitAssistantRequests(
    "سجل مصروف 200 جنيه من الكاش، وحوّل 500 جنيه للبنك، وقولي رصيد فودافون كاش"
  );
  assert.deepEqual(segments, [
    "سجل مصروف 200 جنيه من الكاش",
    "حوّل 500 جنيه للبنك",
    "قولي رصيد فودافون كاش",
  ]);
  assert.equal(classifyIntent(segments[0]).intent, "expense");
  assert.equal(classifyIntent(segments[1]).intent, "transfer");
  assert.equal(classifyIntent(segments[2]).intent, "query");
});

test("dialect classifier: verbs, debt directions, ambiguity", () => {
  const cases: Array<[string, string, boolean]> = [
    ["صرفت 200 جنيه", "expense", false],
    ["دخل لي 500", "income", false],
    ["جاتلي 500", "income", false],
    ["قبضت المرتب", "income", false],
    ["حوّلت 500 للبنك", "transfer", false],
    ["حوّشت 300 لهدف جديد", "savings", false],
    ["عليا 1000 لأحمد", "debt_create", false],
    ["ليا عند أحمد 500", "debt_create", false],
    ["دفعت لأحمد 500 من اللي عليا", "debt_payment", false],
    ["أحمد دفعلي 300 من دينه", "debt_payment_incoming", false],
    // Ambiguous: a lone verb must not decide — the card asks instead.
    ["دفعت 500 لأحمد", "expense", true],
    ["وريني رصيد البنك والكاش", "query", false],
  ];
  for (const [segment, intent, ambiguous] of cases) {
    const c = classifyIntent(segment);
    assert.equal(c.intent, intent, segment);
    assert.equal(c.ambiguous, ambiguous, segment);
  }
});

test("resolver: explicit من/إلى wins, bare transfers keep cash->bank defaults", () => {
  const accs = { cash: acc(1, "الكاش"), bank: acc(2, "البنك"), vf: acc(3, "فودافون كاش") };
  const explicit = resolveTransferAccounts("حوّل من الكاش للبنك 1000", accs);
  assert.equal(explicit.from.id, 1);
  assert.equal(explicit.to.id, 2);
  assert.equal(explicit.explicitFrom, true);
  assert.equal(explicit.explicitTo, true);

  const bare = resolveTransferAccounts("حوّل 500", accs);
  assert.equal(bare.from.id, 1);
  assert.equal(bare.to.id, 2);
  assert.equal(bare.explicitFrom, false);

  const vf = resolveTransferAccounts("حولت 200 من البنك لفودافون كاش", accs);
  assert.equal(vf.from.id, 2);
  assert.equal(vf.to.id, 3);

  const degenerate = resolveTransferAccounts("حوّل من الكاش للكاش 100", accs);
  assert.notEqual(degenerate.from.id, degenerate.to.id, "same-account guard");
});

test("planner: sequential, failure-isolated, order and successes preserved", async () => {
  const order: string[] = [];
  const planned = await executePlannedRequests(["سجل 200", "حوّل 500", "رصيدي كام؟"], async (seg) => {
    order.push(seg);
    if (seg.includes("حوّل")) throw new Error("boom");
    if (seg.includes("سجل")) {
      return {
        text: "جاهز",
        action: {
          type: "expense" as const,
          amount: 20000,
          amountEgp: 200,
          description: "مصروف",
          category: "أخرى",
          accountId: 1,
          accountName: "الكاش",
          requiresConfirmation: true,
          confirmationMessage: "",
        },
      };
    }
    return { text: "رصيدك 0" };
  });
  assert.deepEqual(order, ["سجل 200", "حوّل 500", "رصيدي كام؟"], "strict sequential order");
  assert.deepEqual(planned.map((p) => p.status), ["action", "failed", "answered"]);
  assert.equal(planned[0].actions.length, 1, "successful request keeps its action");
  assert.equal(planned[1].actions.length, 0);
});

test("wiring: classifier/resolver in money handler, idempotency end-to-end", () => {
  const money = readFileSync(join(root, "lib/ai/intents/money.ts"), "utf8");
  assert.equal(money.includes("classifyIntent"), true);
  assert.equal(money.includes("resolveTransferAccounts"), true);

  const debts = readFileSync(join(root, "lib/ai/intents/debts.ts"), "utf8");
  assert.equal(debts.includes("isIncomingDebtPayment"), true);
  assert.equal(debts.includes("owed_to_me"), true);

  const planning = readFileSync(join(root, "lib/ai/intents/planning.ts"), "utf8");
  assert.equal(planning.includes("ايجار"), true, "rent bills recognized");
  assert.equal(planning.includes('"daily"'), true, "daily recurrence supported");

  const route = readFileSync(join(root, "app/api/assistant/route.ts"), "utf8");
  assert.equal(route.includes("findTransactionByIdempotencyKey"), true);
  assert.equal(route.includes("منعاً للتكرار"), true);

  const chat = readFileSync(join(root, "components/assistant/ChatBox.tsx"), "utf8");
  assert.equal(chat.includes("idempotencyKey"), true, "client assigns per-card keys");

  const schema = readFileSync(join(root, "supabase_schema.sql"), "utf8");
  assert.equal(schema.includes("idempotency_key TEXT"), true);
  assert.equal(schema.includes("transactions_user_idempotency_uidx"), true, "user-scoped composite index");
});
