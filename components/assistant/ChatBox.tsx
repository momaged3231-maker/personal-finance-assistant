"use client";

import { useState, useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";
import {
  Bot,
  Send,
  User,
  Loader2,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Camera,
} from "lucide-react";
import { ParsedAction } from "@/lib/types";
import ActionCard from "@/components/assistant/ActionCard";
import { useAssistantVoice } from "@/components/assistant/useAssistantVoice";

interface Message {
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

export default function ChatBox() {
  const searchParams = useSearchParams();
  const initialQuery = searchParams.get("q");

  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const [messages, setMessages] = useState<Message[]>([
    {
      id: "welcome-1",
      role: "assistant",
      content:
        "أهلاً بيك يا فندم! 🤖 أنا المساعد المالي الشخصي بتاعك.\n\nتقدر تسألني أي سؤال عن فلوسك، أو تطلب مني أسجل لك مصاريفك أو إيراداتك مباشرة بالكلام العادي (كتابة أو بالصوت 🎙️)، زي:\n• «صرفت كام النهارده؟»\n• «سجل 75 جنيه سجائر»\n• «دخلت 600 دخل إضافي»\n• «ضيف دين 300 لمحمد»\n• «اعمل هدف توفير 5000»\n• «حط حد لسجائر 400»\n• «امسح آخر مصروف»\n• «لمحتي المالية»\n\nوكمان هقدر أقرالك إشعار بنك أو انستاباي تلصقه هنا 📲، وتلتقط لي صورة فاتورة بالكاميرا وأنا أسجلها لك وحدي 📷.",
      createdAt: new Date().toLocaleTimeString("ar-EG", {
        hour: "2-digit",
        minute: "2-digit",
      }),
    },
  ]);

  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const [autoSpeak, setAutoSpeak] = useState(false);
  const { isListening, setIsListening, speakingId, voiceNotice, setVoiceNotice, toggleListening, speakText, recognitionRef } =
    useAssistantVoice({ onTranscript: (t) => setInput(t) });

  const loadingPhrases = ["بجهز ردك...", "بقرأ حساباتك...", "بفكر في إجابة..."];
  const [loadingTick, setLoadingTick] = useState(0);
  useEffect(() => {
    if (!loading) return;
    const t = setInterval(() => setLoadingTick((c) => c + 1), 650);
    return () => clearInterval(t);
  }, [loading]);
  const loadingPhrase = loadingPhrases[loadingTick % loadingPhrases.length];
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Scan a receipt / invoice photo with AI vision
  async function handleScanFile(file: File) {
    if (!file || loading) return;
    setLoading(true);
    try {
      const reader = new FileReader();
      const dataUrl = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("تعذر قراءة الصورة"));
        reader.readAsDataURL(file);
      });

      const res = await fetch("/api/assistant/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageDataUrl: dataUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "معرفهتش أقرا الفاتورة");

      const botMsgId = "a-" + Date.now();
      setMessages((prev) => [
        ...prev,
        {
          id: botMsgId,
          role: "assistant",
          content: data.text || "قرأت الفاتورة، جاهز أسجلها:",
          action: data.action,
          actionStatus: data.action ? "pending" : undefined,
          createdAt: new Date().toLocaleTimeString("ar-EG", {
            hour: "2-digit",
            minute: "2-digit",
          }),
        },
      ]);
      if (autoSpeak && data.text) speakText(data.text, botMsgId);
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : "حدث خطأ أثناء قراءة الفاتورة";
      setMessages((prev) => [
        ...prev,
        {
          id: "err-" + Date.now(),
          role: "assistant",
          content: `عذراً، ${errMsg}`,
          createdAt: new Date().toLocaleTimeString("ar-EG", {
            hour: "2-digit",
            minute: "2-digit",
          }),
        },
      ]);
    } finally {
      setLoading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  // Auto-scroll
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  // Handle initial query from dashboard teaser
  useEffect(() => {
    if (initialQuery && initialQuery.trim()) {
      sendMessage(initialQuery.trim());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery]);

  // Persist pending cards (with stable idempotency keys) so a refresh or
  // retry never rotates the key or loses unconfirmed requests.
  useEffect(() => {
    try {
      const pending = messages.filter(
        (m) =>
          m.role === "assistant" &&
          (m.actions?.some((_, i) => {
            const s = m.actionStatuses?.[i] || "pending";
            return s === "pending" || s === "failed";
          }) ||
            (m.action && (m.actionStatus === "pending" || m.actionStatus === "failed")))
      );
      if (pending.length) {
        sessionStorage.setItem("sahby-pending-actions-v1", JSON.stringify(pending));
      } else {
        sessionStorage.removeItem("sahby-pending-actions-v1");
      }
    } catch {
      // storage unavailable — cards still work in-memory
    }
  }, [messages]);

  // Load remembered conversation from the server (memory) when the page opens
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/assistant");
        if (!res.ok) return;
        const data = await res.json();
        const history: Array<{ role: "user" | "assistant"; content: string }> = data.history || [];
        if (!active) return;

        const loaded: Message[] = history.map((h, i) => ({
          id: "h-" + i + "-" + Date.now(),
          role: h.role,
          content: h.content,
          createdAt: new Date().toLocaleTimeString("ar-EG", {
            hour: "2-digit",
            minute: "2-digit",
          }),
        }));
        // Restore unconfirmed cards (with their stable idempotency keys)
        // persisted before a refresh — they survive with keys intact.
        let restored: Message[] = [];
        try {
          const rawPending = sessionStorage.getItem("sahby-pending-actions-v1");
          if (rawPending) {
            const parsed = JSON.parse(rawPending) as Message[];
            if (Array.isArray(parsed)) {
              restored = parsed.filter((p) => p && p.id && (p.actions || p.action));
            }
          }
        } catch {
          // corrupted storage — ignore
        }
        setMessages(restored.length ? [...loaded, ...restored] : loaded);
      } catch (e) {
        console.error("Failed to load assistant history", e);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function sendMessage(textToSend?: string) {
    const text = (textToSend || input).trim();
    if (!text || loading) return;

    // Stop listening if active
    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
    }

    const userMessage: Message = {
      id: "u-" + Date.now(),
      role: "user",
      content: text,
      createdAt: new Date().toLocaleTimeString("ar-EG", {
        hour: "2-digit",
        minute: "2-digit",
      }),
    };

    setMessages((prev) => [...prev, userMessage]);
    if (!textToSend) setInput("");
    setLoading(true);

    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "خطأ في الاتصال بالمساعد");

      const botMsgId = "a-" + Date.now();
      // Normalize to a plain actions array: some cached API responses /
      // service-worker payloads may nest or omit fields — render must never
      // depend on the optional chaining shape of the network payload.
      const rawActions: ParsedAction[] = Array.isArray(data.actions) && data.actions.length > 0
        ? data.actions
        : data.action
          ? [data.action]
          : [];
      // Idempotency: stable per-card key so a retry/reconnect never
      // double-saves (server dedupes on this key).
      const incomingActions: ParsedAction[] = rawActions.map((a, i) =>
        a.idempotencyKey ? a : { ...a, idempotencyKey: `${botMsgId}:${i}` }
      );
      const botMessage: Message = {
        id: botMsgId,
        role: "assistant",
        content: data.text || "تمام يا باشا!",
        action: incomingActions.length === 1 ? incomingActions[0] : undefined,
        actions: incomingActions.length > 1 ? incomingActions : undefined,
        actionStatus: incomingActions.length === 1 ? "pending" : undefined,
        actionStatuses:
          incomingActions.length > 1
            ? Object.fromEntries(incomingActions.map((_: ParsedAction, i: number) => [i, "pending"]))
            : undefined,
        createdAt: new Date().toLocaleTimeString("ar-EG", {
          hour: "2-digit",
          minute: "2-digit",
        }),
      };

      setMessages((prev) => [...prev, botMessage]);

      // If auto-speak enabled, speak the answer
      if (autoSpeak) {
        speakText(botMessage.content, botMsgId);
      }
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : "حدث خطأ غير متوقع";
      setMessages((prev) => [
        ...prev,
        {
          id: "err-" + Date.now(),
          role: "assistant",
          content: `عذراً، حدث خطأ: ${errMsg}`,
          createdAt: new Date().toLocaleTimeString("ar-EG", {
            hour: "2-digit",
            minute: "2-digit",
          }),
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  // Handle Action Confirmation
  async function handleConfirmAction(messageId: string, action: ParsedAction, actionIndex = 0) {
    const slot = `${messageId}:${actionIndex}`;
    const draft = messages.find((m) => m.id === messageId)?.actionDrafts?.[actionIndex];
    // AMBIG gate: nothing is ledgered until the user picks type+category.
    if (action.needsTypeConfirmation && !draft) {
      setActionNotice("اختار النوع والتصنيف الأول قبل الحفظ 👆");
      return;
    }
    const effectiveAction: ParsedAction = draft
      ? {
          ...action,
          type: draft.type as ParsedAction["type"],
          category: draft.category,
          typeConfirmedByUser: true,
        }
      : action;
    setConfirmingId(slot);
    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmAction: effectiveAction }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "فشل تنفيذ العملية");

      const replyText = `تم حفظ العملية بنجاح! ✅\nتم تحديث الأرصدة وإحصائيات اليوم فوراً.`;

      // Update message state to confirmed
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== messageId) return m;
          const updated = {
            ...m,
            content: `${m.content}\n\n✅ ${data.text || replyText}`,
          };
          if (m.actions) {
            return {
              ...updated,
              actionStatuses: { ...(m.actionStatuses || {}), [actionIndex]: "confirmed" as const },
            };
          }
          return { ...updated, actionStatus: "confirmed" as const };
        })
      );

      if (autoSpeak) {
        speakText("تم حفظ العملية بنجاح وتحديث رصيدك فوراً");
      }
    } catch (e: unknown) {
      // Mark ONLY this card failed — siblings keep their states, and this
      // card can be retried without re-executing anything that succeeded.
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== messageId) return m;
          if (m.actions) {
            return {
              ...m,
              actionStatuses: { ...(m.actionStatuses || {}), [actionIndex]: "failed" as const },
            };
          }
          return { ...m, actionStatus: "failed" as const };
        })
      );
      setActionNotice(e instanceof Error ? e.message : "فشل الحفظ — تقدر تعيد المحاولة من البطاقة");
    } finally {
      setConfirmingId(null);
    }
  }

  function setActionDraft(messageId: string, actionIndex: number, patch: Partial<{ type: string; category: string }>) {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId) return m;
        const current = m.actionDrafts?.[actionIndex] || {
          type: m.actions?.[actionIndex]?.type || m.action?.type || "expense",
          category: m.actions?.[actionIndex]?.category || m.action?.category || "أخرى",
        };
        return {
          ...m,
          actionDrafts: { ...(m.actionDrafts || {}), [actionIndex]: { ...current, ...patch } },
        };
      })
    );
  }

  function handleCancelAction(messageId: string, actionIndex?: number) {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId) return m;
        if (m.actions && actionIndex !== undefined) {
          return {
            ...m,
            actionStatuses: { ...(m.actionStatuses || {}), [actionIndex]: "cancelled" as const },
          };
        }
        return { ...m, actionStatus: "cancelled" };
      })
    );
  }

  const quickChips = [
    "صرفت كام النهارده؟",
    "معايا كام؟",
    "سجل 75 جنيه سجائر",
    "دخلت 600 دخل إضافي",
    "ضيف دين 300 لمحمد",
    "اعمل هدف توفير 5000",
    "حط حد لسجائر 400",
    "امسح آخر مصروف",
    "المتاح بعد الالتزامات كام؟",
    "لمحتي المالية",
    "وتيرة صرفي",
    "تنبيهات الميزانية",
  ];

  return (
    <div className="flex flex-col h-[75vh] glass-card rounded-3xl overflow-hidden border border-slate-800 shadow-2xl">
      {/* Assistant Header */}
      <div className="p-4 border-b border-slate-800/80 bg-slate-900/60 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-indigo-500 to-blue-500 flex items-center justify-center text-white shadow-lg shadow-indigo-500/20">
            <Bot className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              المساعد المالي الشخصي
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            </h2>
            <span className="text-[11px] text-slate-400">
              يدعم المحادثة الصوتية والكتابية • بالعامية المصرية
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Toggle Auto Voice Readout */}
          <button
            onClick={() => setAutoSpeak(!autoSpeak)}
            title={autoSpeak ? "إيقاف الرد الصوتي التلقائي" : "تشغيل الرد الصوتي التلقائي"}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all ${
              autoSpeak
                ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-300"
                : "bg-slate-800/80 border-slate-700/60 text-slate-400 hover:text-slate-200"
            }`}
          >
            {autoSpeak ? (
              <>
                <Volume2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">صوت تلقائي مُفعل</span>
              </>
            ) : (
              <>
                <VolumeX className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">صوت تلقائي</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Messages Scroll Area */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.map((m) => {
          const isUser = m.role === "user";
          return (
            <div
              key={m.id}
              className={`flex items-start gap-2.5 ${
                isUser ? "flex-row-reverse" : "flex-row"
              }`}
            >
              {/* Avatar */}
              <div
                className={`w-8 h-8 rounded-xl flex items-center justify-center text-xs shrink-0 ${
                  isUser
                    ? "bg-blue-600 text-white"
                    : "bg-indigo-600/30 text-indigo-300 border border-indigo-500/30"
                }`}
              >
                {isUser ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
              </div>

              {/* Message Bubble */}
              <div
                className={`max-w-[85%] sm:max-w-[75%] rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap relative group ${
                  isUser
                    ? "bg-blue-600 text-white rounded-tl-sm shadow-md shadow-blue-600/20"
                    : "glass-panel bg-slate-900/90 text-slate-200 rounded-tr-sm border-slate-800"
                }`}
              >
                <div>{m.content}</div>

                {/* Speaker icon for assistant message */}
                {!isUser && (
                  <button
                    onClick={() => speakText(m.content, m.id)}
                    className="absolute -bottom-2 -left-2 p-1 rounded-lg bg-slate-800 text-slate-400 hover:text-blue-400 hover:bg-slate-700 opacity-80 group-hover:opacity-100 transition-opacity"
                    title="استمع للرسالة بصوت مسموع"
                  >
                    <Volume2
                      className={`w-3.5 h-3.5 ${
                        speakingId === m.id ? "text-emerald-400 animate-pulse" : ""
                      }`}
                    />
                  </button>
                )}

                {/* Parsed Action Cards — one per request in the message */}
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
                      confirming={confirmingId === m.id + ":" + idx}
                      onConfirm={() => handleConfirmAction(m.id, a, idx)}
                      onCancel={() => handleCancelAction(m.id, idx)}
                      onDraftChange={(patch) => setActionDraft(m.id, idx, patch)}
                    />
                  );
                })}
                {(() => {
                  const statuses = m.actions
                    ? m.actions.map((_, i) => m.actionStatuses?.[i] || "pending")
                    : m.actionStatus
                      ? [m.actionStatus]
                      : [];
                  if (!statuses.length || statuses.some((s) => s === "pending")) return null;
                  const ok = statuses.filter((s) => s === "confirmed").length;
                  const failed = statuses.filter((s) => s === "failed").length;
                  const cancelled = statuses.filter((s) => s === "cancelled").length;
                  return (
                    <p className="mt-2 text-[11px] font-bold text-slate-300 bg-slate-900/50 border border-slate-800 rounded-lg px-2.5 py-1.5">
                      النتيجة: تم تسجيل {ok} ✅
                      {failed ? ` · فشل ${failed} ❌ (أعد المحاولة من بطاقته)` : ""}
                      {cancelled ? ` · أُلغي ${cancelled}` : ""}
                    </p>
                  );
                })()}
                <div
                  className={`text-[10px] mt-1.5 ${
                    isUser ? "text-blue-200" : "text-slate-500"
                  }`}
                >
                  {m.createdAt}
                </div>
              </div>
            </div>
          );
        })}

        {loading && (
          <div className="flex items-center gap-2 text-slate-400 text-xs p-2">
            <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
            <span>{loadingPhrase}</span>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Voice Listening Banner */}
      {isListening && (
        <div className="px-4 py-2 bg-rose-500/20 border-t border-rose-500/40 flex items-center justify-between text-xs text-rose-300 animate-pulse">
          <div className="flex items-center gap-2 font-bold">
            <Mic className="w-4 h-4 text-rose-400" />
            <span>جاري الاستماع لصوتك الآن... تكلّم بالعامية المصرية (مثال: «سجل 50 جنيه بنزين»)</span>
          </div>
          <button
            onClick={toggleListening}
            className="px-2 py-0.5 rounded-lg bg-rose-600 text-white text-[11px] font-bold"
          >
            إيقاف
          </button>
        </div>
      )}

      {/* Action notice (ambiguous-card gate / confirm failures) */}
      {actionNotice && (
        <div className="px-4 py-2 bg-amber-500/15 border-t border-amber-500/30 flex items-center justify-between gap-3 text-xs text-amber-300">
          <span className="font-bold">{actionNotice}</span>
          <button
            onClick={() => setActionNotice(null)}
            className="px-2 py-0.5 rounded-lg bg-amber-600 text-white text-[11px] font-bold shrink-0"
          >
            إغلاق
          </button>
        </div>
      )}

      {/* Voice notice (mic/TTS problems are shown, never silent) */}
      {voiceNotice && (
        <div className="px-4 py-2 bg-amber-500/15 border-t border-amber-500/30 flex items-center justify-between gap-3 text-xs text-amber-300">
          <span className="font-bold">{voiceNotice}</span>
          <button
            onClick={() => setVoiceNotice(null)}
            className="px-2 py-0.5 rounded-lg bg-amber-600 text-white text-[11px] font-bold shrink-0"
          >
            إغلاق
          </button>
        </div>
      )}

      {/* Quick Suggestion Chips */}
      <div className="px-4 py-2 border-t border-slate-800/60 bg-slate-950/40 flex items-center gap-2 overflow-x-auto no-scrollbar">
        {quickChips.map((chip, i) => (
          <button
            key={i}
            onClick={() => sendMessage(chip)}
            className="text-[11px] px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white border border-slate-800 shrink-0 transition-colors"
          >
            {chip}
          </button>
        ))}
      </div>

      {/* Input Box */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendMessage();
        }}
        className="p-3.5 border-t border-slate-800 bg-slate-900/80 flex items-center gap-2"
      >
        {/* Scan receipt photo button */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleScanFile(file);
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={loading}
          title="صوّر فاتورة أو إيصال ويسجل تلقائياً"
          className="w-11 h-11 rounded-2xl flex items-center justify-center transition-all shrink-0 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 disabled:opacity-40"
        >
          <Camera className="w-5 h-5 text-amber-400" />
        </button>

        {/* Voice Input Microphone Button */}
        <button
          type="button"
          onClick={toggleListening}
          title={isListening ? "إيقاف الاستماع" : "التحدث صوتياً للمساعد"}
          className={`w-11 h-11 rounded-2xl flex items-center justify-center transition-all shrink-0 ${
            isListening
              ? "bg-rose-600 text-white shadow-lg shadow-rose-600/50 animate-bounce"
              : "bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700"
          }`}
        >
          {isListening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5 text-blue-400" />}
        </button>

        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={isListening ? "جاري الاستماع لصوتك..." : "اكتب سؤالك أو اضغط على المايك للتحدث صوتياً..."}
          className="flex-1 min-w-0 w-full px-4 py-2.5 bg-slate-950 border border-slate-700 rounded-2xl text-white text-sm placeholder-slate-500 focus:outline-none focus:border-blue-500"
        />

        <button
          type="submit"
          disabled={!input.trim() || loading}
          className="w-11 h-11 rounded-2xl bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center transition-all disabled:opacity-40 disabled:hover:bg-blue-600 shadow-md shadow-blue-600/30 shrink-0"
        >
          <Send className="w-4 h-4 rotate-180" />
        </button>
      </form>
    </div>
  );
}
