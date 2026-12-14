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

test("multi-request: assistant returns one action per request and ChatBox confirms each independently", () => {
  const ai = readFileSync(join(root, "lib/ai.ts"), "utf8");
  assert.equal(ai.includes("splitAssistantRequests"), true);
  assert.equal(ai.includes("actions,"), true, "multi branch returns actions array");
  assert.equal(
    ai.includes('debtPairs.length > 1'),
    true,
    "all debts become separate actions"
  );
  assert.equal(ai.includes("هسجلهم واحد واحد"), false, "no more silent 'write the next one'");

  const types = readFileSync(join(root, "lib/types.ts"), "utf8");
  assert.equal(types.includes("actions?: ParsedAction[]"), true);

  const chat = readFileSync(join(root, "components/assistant/ChatBox.tsx"), "utf8");
  assert.equal(chat.includes("m.actions || (m.action ? [m.action] : [])"), true, "renders every action");
  assert.equal(chat.includes("actionStatuses"), true, "per-action confirmation state");
  assert.equal(chat.includes("handleConfirmAction(m.id, a, idx)"), true, "confirm targets one action");
  assert.equal(chat.includes("طلب ${idx + 1} من ${m.actions.length}"), true, "numbered cards");
});
