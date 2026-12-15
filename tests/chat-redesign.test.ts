import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("composer: multiline textarea with Enter-to-send and auto-resize", () => {
  const chat = read("components/assistant/ChatBox.tsx");
  assert.ok(chat.includes("<textarea"), "multiline composer (long bank notifications fit)");
  assert.ok(chat.includes('e.key === "Enter" && !e.shiftKey'), "Enter sends, Shift+Enter newline");
  assert.ok(chat.includes("isComposing"), "IME composition does not premature-submit");
  assert.ok(chat.includes("Math.min(el.scrollHeight, 144)"), "auto-resize capped at 6 lines");
  assert.ok(chat.includes("chat-composer"), "token-driven composer surface");
});

test("smoothness: memoized rows, grouped avatars, stick-to-bottom scroll", () => {
  const chat = read("components/assistant/ChatBox.tsx");
  const row = read("components/assistant/ChatRow.tsx");
  assert.ok(row.includes("export default memo(ChatRow)"), "rows memo-skip on unrelated state changes");
  assert.ok(chat.includes("handleConfirmAction = useCallback"), "stable row callbacks");
  assert.ok(chat.includes("showAvatar={i === 0 || messages[i - 1]?.role !== m.role}"), "avatars only at group starts");
  assert.ok(chat.includes("nearBottomRef"), "stick-to-bottom tracking");
  assert.ok(chat.includes('aria-label="النزول لآخر الرسائل"'), "scroll-to-bottom affordance");
  assert.ok(row.includes("chat-msg-in"), "entrance motion on rows");
});

test("typing indicator + welcome: dots bubble and tappable examples", () => {
  const chat = read("components/assistant/ChatBox.tsx");
  const row = read("components/assistant/ChatRow.tsx");
  assert.ok(chat.includes("chat-typing-dot"), "typing dots while waiting");
  assert.ok(chat.includes("loadingPhrase"), "rotating status phrase kept");
  assert.ok(row.includes('m.id === "welcome-1"'), "rich welcome state");
  assert.ok(row.includes("WELCOME_EXAMPLES"), "tappable example prompts");
  assert.ok(row.includes("onSuggestion(ex)"), "examples send directly");
});

test("tokens: chat surfaces use sahby tokens, not raw slate/blue palette", () => {
  const css = read("app/globals.css");
  for (const frag of [
    ".chat-bubble-user",
    ".chat-bubble-assistant",
    ".chat-composer",
    "@keyframes chat-in",
    "@keyframes chat-dot",
    "prefers-reduced-motion",
  ]) {
    assert.ok(css.includes(frag), `globals.css defines ${frag}`);
  }
  const chat = read("components/assistant/ChatBox.tsx");
  assert.equal(chat.includes("bg-blue-600"), false, "no legacy blue bubbles");
  assert.equal(chat.includes("bg-slate-900"), false, "no legacy slate surfaces in ChatBox");
  const card = read("components/assistant/ActionCard.tsx");
  assert.ok(card.includes("chat-action-card"), "action cards token-styled");
  assert.equal(card.includes("bg-slate-950"), false, "no legacy dark card interior");
});

test("rich text + scroll guard: bold renders safely, programmatic scrolls do not unstuck", () => {
  const row = read("components/assistant/ChatRow.tsx");
  assert.ok(row.includes("renderRichText"), "markdown-lite renderer exists");
  assert.ok(row.includes("<strong"), "bold renders as strong (escaped, no innerHTML)");
  assert.equal(row.includes("dangerouslySetInnerHTML"), false, "no innerHTML injection surface");
  const chat = read("components/assistant/ChatBox.tsx");
  assert.ok(chat.includes("programmaticScrollRef"), "programmatic scroll guard");
  assert.ok(chat.includes("scrollRef.current.scrollTop = scrollRef.current.scrollHeight"), "exact landing after content growth");
  assert.ok(chat.includes("hasScrolledRef.current = false"), "history load jumps instantly to latest");
});

test("logic preserved: idempotency, AMBIG gate, optimistic send, persistence", () => {
  const chat = read("components/assistant/ChatBox.tsx");
  assert.ok(chat.includes("sahby-pending-actions-v1"), "pending-card persistence kept");
  assert.ok(chat.includes("idempotencyKey"), "per-card keys kept");
  assert.ok(chat.includes("needsTypeConfirmation && !draft"), "AMBIG gate kept");
  assert.ok(chat.includes("setMessages((prev) => [...prev, userMessage])"), "optimistic user bubble kept");
  assert.ok(chat.includes("useAssistantVoice"), "voice delegation kept");
});
