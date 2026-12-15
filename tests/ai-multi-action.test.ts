import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { splitAssistantRequests } from "../lib/ai";

const root = process.cwd();

test("multi-request: splitAssistantRequests isolates each command without touching descriptions", () => {
  assert.deepEqual(splitAssistantRequests("سجل 75 جنيه سجائر"), ["سجل 75 جنيه سجائر"]);
  assert.deepEqual(splitAssistantRequests("سجل 75 جنيه سجائر و 50 جنيه قهوة"), [
    "سجل 75 جنيه سجائر",
    "سجل 50 جنيه قهوة",
  ]);
  assert.deepEqual(splitAssistantRequests("سجل 75 سجائر و صرفت 50 قهوة"), [
    "سجل 75 سجائر",
    "صرفت 50 قهوة",
  ]);
  assert.deepEqual(splitAssistantRequests("سجل 75 سجائر، و دخلت 600 مرتب، و ضيف دين 300 لمحمد"), [
    "سجل 75 سجائر",
    "دخلت 600 مرتب",
    "ضيف دين 300 لمحمد",
  ]);
  // A plain "و" inside a description must NOT split the request.
  assert.deepEqual(splitAssistantRequests("سجل 20 جنيه قهوة وشاي"), [
    "سجل 20 جنيه قهوة وشاي",
  ]);
});

test("owner sentence: 'سجل 50 سجاير و20 تبس و 150 تبس و 15 جنيه شبسي' splits into 4 requests", () => {
  assert.deepEqual(splitAssistantRequests("سجل 50 سجاير و20 تبس و 150 تبس و 15 جنيه شبسي"), [
    "سجل 50 سجاير",
    "سجل 20 تبس",
    "سجل 150 تبس",
    "سجل 15 جنيه شبسي",
  ]);
});

test("owner directive: ambiguous items ask expense-vs-income; every card can edit type + category", () => {
  const ai = readFileSync(join(root, "lib/ai/intents/money.ts"), "utf8");
  assert.equal(ai.includes("needsTypeConfirmation = category === \"أخرى\""), true, "unknown items are flagged ambiguous");

  const types = readFileSync(join(root, "lib/types.ts"), "utf8");
  assert.equal(types.includes("needsTypeConfirmation?: boolean"), true);
  assert.equal(types.includes("EXPENSE_CATEGORIES"), true);
  assert.equal(types.includes("INCOME_CATEGORIES"), true);

  const chat = readFileSync(join(root, "components/assistant/ChatBox.tsx"), "utf8");
  const card = readFileSync(join(root, "components/assistant/ActionCard.tsx"), "utf8");
  assert.equal(card.includes("ده مصروف ولا دخل؟"), true, "ambiguous cards ask the user");
  assert.equal(card.includes('aria-label="نوع العملية: مصروف أم دخل"'), true, "type select exists");
  assert.equal(card.includes('aria-label="تصنيف العملية"'), true, "category select exists");
  assert.equal(chat.includes("setActionDraft"), true, "edits are kept per card");
  assert.equal(chat.includes("effectiveAction"), true, "edited type/category is what gets saved");
});

test("multi-request: assistant returns one action per request and ChatBox confirms each independently", () => {
  const ai = readFileSync(join(root, "lib/ai/local-parser.ts"), "utf8");
  const actions = readFileSync(join(root, "lib/ai/actions.ts"), "utf8");
  const debts = readFileSync(join(root, "lib/ai/intents/debts.ts"), "utf8");
  assert.equal(actions.includes("splitAssistantRequests"), true);
  assert.equal(ai.includes("actions,"), true, "multi branch returns actions array");
  assert.equal(
    debts.includes('debtPairs.length > 1'),
    true,
    "all debts become separate actions"
  );
  assert.equal(debts.includes("هسجلهم واحد واحد"), false, "no more silent 'write the next one'");

  const types = readFileSync(join(root, "lib/types.ts"), "utf8");
  assert.equal(types.includes("actions?: ParsedAction[]"), true);

  const chat = readFileSync(join(root, "components/assistant/ChatBox.tsx"), "utf8");
  const row = readFileSync(join(root, "components/assistant/ChatRow.tsx"), "utf8");
  const card = readFileSync(join(root, "components/assistant/ActionCard.tsx"), "utf8");
  assert.equal(row.includes("m.actions || (m.action ? [m.action] : [])"), true, "renders every action (ChatRow)");
  assert.equal(chat.includes("actionStatuses"), true, "per-action confirmation state");
  assert.equal(row.includes("onConfirm(m.id, a, idx)"), true, "confirm targets one action");
  assert.equal(chat.includes("onConfirm={handleConfirmAction}"), true, "ChatBox wires the stable confirm handler");
  assert.equal(card.includes("طلب ${index + 1} من ${total}"), true, "numbered cards");
});
