import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const lines = (rel: string) => readFileSync(join(root, rel), "utf8").split("\n").length;

test("phase 2: lib/ai.ts is a thin facade over lib/ai/* modules", () => {
  for (const rel of [
    "lib/ai/providers.ts",
    "lib/ai/memory.ts",
    "lib/ai/text.ts",
    "lib/ai/obligations.ts",
    "lib/ai/insights.ts",
    "lib/ai/actions.ts",
    "lib/ai/scan.ts",
    "lib/ai/prompts.ts",
    "lib/ai/local-parser.ts",
  ]) {
    assert.equal(existsSync(join(root, rel)), true, rel);
  }
  assert.equal(lines("lib/ai.ts") < 300, true, "facade stays thin (was 2053 lines)");
  const facade = readFileSync(join(root, "lib/ai.ts"), "utf8");
  assert.equal(facade.includes("export async function processAssistantMessage"), true);
  assert.equal(facade.includes('from "./ai/providers"'), true);
  assert.equal(facade.includes('from "./ai/local-parser"'), true);
  assert.equal(facade.includes('from "./ai/prompts"'), true);
  assert.equal(facade.includes('from "./ai/actions"'), true);

  const prompts = readFileSync(join(root, "lib/ai/prompts.ts"), "utf8");
  assert.equal(prompts.includes("export function buildSystemPrompt"), true);
});

test("phase 2: ChatBox delegates voice + action cards; debts page delegates data", () => {
  const chat = readFileSync(join(root, "components/assistant/ChatBox.tsx"), "utf8");
  assert.equal(chat.includes("useAssistantVoice"), true);
  assert.equal(chat.includes("ChatRow"), true, "rows delegate rendering (PR-40 memo split)");
  const row = readFileSync(join(root, "components/assistant/ChatRow.tsx"), "utf8");
  assert.equal(row.includes("ActionCard"), true, "cards render via ChatRow");
  assert.equal(chat.includes("SpeechRecognition"), false, "recognition lives in the hook now");
  assert.equal(lines("components/assistant/ChatBox.tsx") < 700, true, "ChatBox shrank from 923 lines");

  const card = readFileSync(join(root, "components/assistant/ActionCard.tsx"), "utf8");
  assert.equal(card.includes("export default function ActionCard"), true);
  assert.equal(card.includes('aria-label="نوع العملية: مصروف أم دخل"'), true);

  const debts = readFileSync(join(root, "app/debts/page.tsx"), "utf8");
  assert.equal(debts.includes("useDebtsData"), true);
  assert.equal(existsSync(join(root, "lib/hooks/useDebtsData.ts")), true);
});
