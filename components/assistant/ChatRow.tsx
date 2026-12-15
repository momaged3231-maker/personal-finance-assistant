"use client";

// One chat row: bubble + confirmation cards + outcome meta (PR-40 split
// from ChatBox so unchanged rows memo-skip on composer keystrokes).
// Visuals are token-driven (globals.css chat-* classes): deep-green user
// bubbles, warm paper assistant bubbles, gold-ringed action cards kept
// OUTSIDE the bubble at full readable width.

import { memo } from "react";
import Image from "next/image";
import { Volume2 } from "lucide-react";
import { ParsedAction } from "@/lib/types";
import ActionCard from "@/components/assistant/ActionCard";

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  action?: ParsedAction;
  /** Several requests in one message — each confirmed/saved independently. */
  actions?: ParsedAction[];
  actionStatus?: "pending" | "confirmed" | "cancelled" | "failed";
  actionStatuses?: Record<number, "pending" | "confirmed" | "cancelled" | "failed">;
  /** User-adjusted type/category per action card before confirming. */
  actionDrafts?: Record<number, { type: string; category: string }>;
  createdAt: string;
}

interface ChatRowProps {
  m: Message;
  showAvatar: boolean;
  isSpeaking: boolean;
  confirmingSlot: string | null;
  onSpeak: (m: Message) => void;
  onConfirm: (messageId: string, action: ParsedAction, actionIndex: number) => void;
  onCancel: (messageId: string, actionIndex: number) => void;
  onDraftChange: (messageId: string, actionIndex: number, patch: Partial<{ type: string; category: string }>) => void;
  onSuggestion: (text: string) => void;
}

const WELCOME_EXAMPLES = ["صرفت كام النهارده؟", "سجل 75 جنيه سجائر", "معايا كام؟", "لمحتي المالية"];

// Minimal safe rich text: model answers arrive with **bold** and ##
// headings. Render bold as <strong> (React-escaped, never innerHTML),
// drop heading markers/backticks. Newlines stay via whitespace-pre-wrap.
function renderRichText(content: string) {
  const cleaned = content.replace(/(^|\n)#{1,6}\s+/g, "$1").replace(/`+/g, "");
  return cleaned.split(/(\*\*[^*\n]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? (
      <strong key={i} className="font-bold">
        {part.slice(2, -2)}
      </strong>
    ) : (
      <span key={i}>{part}</span>
    )
  );
}

function AssistantAvatar({ size = "w-9 h-9" }: { size?: string }) {
  return (
    <div className={`${size} chat-avatar-ai relative rounded-2xl overflow-hidden shrink-0 mt-0.5`} aria-hidden="true">
      <Image src="/logo.svg" alt="" fill sizes="56px" className="object-contain p-1.5" />
    </div>
  );
}

function ChatRow({ m, showAvatar, isSpeaking, confirmingSlot, onSpeak, onConfirm, onCancel, onDraftChange, onSuggestion }: ChatRowProps) {
  // First-run welcome: a calm intro card with tappable examples instead of
  // a wall of text inside a bubble.
  if (m.id === "welcome-1") {
    return (
      <div className="chat-msg-in flex flex-col items-center text-center px-2 pt-4 pb-3">
        <AssistantAvatar size="w-14 h-14 rounded-[20px]" />
        <h3 className="mt-3 text-base font-extrabold text-[var(--sahby-ink)]">أهلاً بيك، أنا صاحبي 👋</h3>
        <p className="mt-1.5 text-[13px] leading-6 text-[var(--sahby-muted)] max-w-md">
          اسألني عن فلوسك أو سيبني أسجلها لك بالكلام العادي — كتابة أو صوت.
          ولو في فاتورة، صوّرها بالكاميرا وأنا أسجلها لك.
        </p>
        <div className="mt-4 grid grid-cols-2 gap-2 w-full max-w-lg">
          {WELCOME_EXAMPLES.map((ex) => (
            <button
              key={ex}
              onClick={() => onSuggestion(ex)}
              className="chat-chip min-h-[48px] rounded-2xl px-3.5 py-2.5 text-[13px] font-semibold text-start"
            >
              {ex}
            </button>
          ))}
        </div>
      </div>
    );
  }

  const isUser = m.role === "user";
  const statuses = m.actions
    ? m.actions.map((_, i) => m.actionStatuses?.[i] || "pending")
    : m.actionStatus
      ? [m.actionStatus]
      : [];
  const settled = statuses.length > 0 && !statuses.some((s) => s === "pending");
  const okCount = statuses.filter((s) => s === "confirmed").length;
  const failedCount = statuses.filter((s) => s === "failed").length;
  const cancelledCount = statuses.filter((s) => s === "cancelled").length;

  return (
    <div className={`chat-msg-in chat-row flex w-full ${isUser ? "justify-end" : "justify-start"}`}>
      {!isUser && (showAvatar ? <AssistantAvatar /> : <span className="w-9 shrink-0" aria-hidden="true" />)}

      <div
        className={`group flex flex-col min-w-0 ${
          isUser ? "max-w-[86%] sm:max-w-[72%]" : "flex-1 max-w-[92%] sm:max-w-[640px] ms-2.5"
        }`}
      >
        <div
          className={`w-fit max-w-full px-3.5 py-2.5 text-[14px] leading-[1.65] font-normal whitespace-pre-wrap break-words ${
            isUser ? "chat-bubble-user" : "chat-bubble-assistant"
          }`}
        >
          {renderRichText(m.content)}
        </div>

        {/* Parsed Action Cards — one per request, full readable width */}
        {!isUser && (
          <div className="mt-2 space-y-2 w-full">
            {(m.actions || (m.action ? [m.action] : [])).map((a, idx) => {
              const status = m.actions
                ? m.actionStatuses?.[idx] || "pending"
                : m.actionStatus || "pending";
              if (status !== "pending" && status !== "failed") return null;
              return (
                <ActionCard
                  key={m.id + "-action-" + idx}
                  a={a}
                  index={idx}
                  total={m.actions?.length || 1}
                  slotId={m.id + ":" + idx}
                  draft={m.actionDrafts?.[idx]}
                  status={status === "failed" ? "failed" : "pending"}
                  confirming={confirmingSlot === m.id + ":" + idx}
                  onConfirm={() => onConfirm(m.id, a, idx)}
                  onCancel={() => onCancel(m.id, idx)}
                  onDraftChange={(patch) => onDraftChange(m.id, idx, patch)}
                />
              );
            })}
            {settled && (
              <p className="inline-flex items-center rounded-full border border-[var(--sahby-line)] bg-[var(--sahby-surface-2)] text-[var(--sahby-ink-soft)] px-3 py-1.5 text-[11px] font-bold">
                النتيجة: تم تسجيل {okCount} ✅
                {failedCount ? ` · فشل ${failedCount} ❌ (أعد المحاولة من بطاقته)` : ""}
                {cancelledCount ? ` · أُلغي ${cancelledCount}` : ""}
              </p>
            )}
          </div>
        )}

        {/* Meta row: time (+ listen on assistant rows), never overlapping */}
        <div className={`flex items-center gap-1 mt-1 ${isUser ? "self-end" : "self-start"}`}>
          <span className="text-[10px] text-[var(--sahby-muted)] px-1">{m.createdAt}</span>
          {!isUser && (
            <button
              onClick={() => onSpeak(m)}
              aria-label="استمع للرسالة بصوت مسموع"
              title="استمع للرسالة بصوت مسموع"
              className="p-2.5 -m-1.5 rounded-full text-[var(--sahby-muted)] hover:text-[var(--sahby-green)] transition-opacity opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100"
            >
              <Volume2 className={`w-4 h-4 ${isSpeaking ? "text-[var(--sahby-green)] animate-pulse" : ""}`} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default memo(ChatRow);
