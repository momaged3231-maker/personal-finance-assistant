"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import Image from "next/image";
import { Send, Mic, MicOff, Volume2, VolumeX, Camera, ArrowDown, X } from "lucide-react";
import { ParsedAction } from "@/lib/types";
import ChatRow, { type Message } from "@/components/assistant/ChatRow";
import { useAssistantVoice } from "@/components/assistant/useAssistantVoice";

export default function ChatBox() {
  const searchParams = useSearchParams();
  const initialQuery = searchParams.get("q");

  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const [messages, setMessages] = useState<Message[]>([
    {
      id: "welcome-1",
      role: "assistant",
      content: "أهلاً بيك! أنا صاحبي، مساعدك المالي.",
      createdAt: new Date().toLocaleTimeString("ar-EG", {
        hour: "2-digit",
        minute: "2-digit",
      }),
    },
  ]);

  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nearBottomRef = useRef(true);
  const hasScrolledRef = useRef(false);
  const programmaticScrollRef = useRef(false);
  const [showScrollDown, setShowScrollDown] = useState(false);

  const [autoSpeak, setAutoSpeak] = useState(false);
  const { isListening, setIsListening, speakingId, voiceNotice, setVoiceNotice, toggleListening, speakText, recognitionRef } =
    useAssistantVoice({ onTranscript: (t) => setInput(t) });

  // Latest-value refs so row callbacks stay referentially stable (memo).
  const messagesRef = useRef(messages);
  const speakRef = useRef(speakText);
  const autoSpeakRef = useRef(autoSpeak);
  useEffect(() => {
    messagesRef.current = messages;
    speakRef.current = speakText;
    autoSpeakRef.current = autoSpeak;
  });

  const loadingPhrases = ["بجهز ردك...", "بقرأ حساباتك...", "بفكر في إجابة..."];
  const [loadingTick, setLoadingTick] = useState(0);
  useEffect(() => {
    if (!loading) return;
    const t = setInterval(() => setLoadingTick((c) => c + 1), 1500);
    return () => clearInterval(t);
  }, [loading]);
  const loadingPhrase = loadingPhrases[loadingTick % loadingPhrases.length];

  // Auto-resize the composer up to ~6 lines (bank notifications paste well).
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 144) + "px";
  }, [input]);

  function scrollToBottomNow(behavior: ScrollBehavior) {
    const el = scrollRef.current;
    if (!el) return;
    programmaticScrollRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior });
    window.setTimeout(() => {
      programmaticScrollRef.current = false;
      // Content can grow after the scroll starts (typing bubble replaced
      // by a taller answer, deferred row actualization) — land exactly.
      if (nearBottomRef.current && scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    }, 700);
  }

  // Stick-to-bottom: smooth-append only while the user is near the end;
  // reading history above is never yanked. First paint jumps instantly.
  useEffect(() => {
    if (!scrollRef.current || !nearBottomRef.current) return;
    scrollToBottomNow(hasScrolledRef.current ? "smooth" : "auto");
    hasScrolledRef.current = true;
  }, [messages, loading]);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    // Ignore intermediate positions of our own programmatic scroll —
    // otherwise a smooth jump to the bottom flips stickiness off midway.
    if (programmaticScrollRef.current) {
      if (near) {
        programmaticScrollRef.current = false;
        nearBottomRef.current = true;
        setShowScrollDown(false);
      }
      return;
    }
    nearBottomRef.current = near;
    setShowScrollDown(!near && messagesRef.current.length > 1);
  }

  function scrollToBottom() {
    nearBottomRef.current = true;
    setShowScrollDown(false);
    scrollToBottomNow("smooth");
  }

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
        // History paint jumps straight to the latest message (no smooth
        // descent through the whole transcript on open).
        hasScrolledRef.current = false;
        nearBottomRef.current = true;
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

    nearBottomRef.current = true;
    setShowScrollDown(false);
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

  // Stable suggestion sender for memoized rows (reads latest sendMessage).
  const sendRef = useRef(sendMessage);
  useEffect(() => {
    sendRef.current = sendMessage;
  });
  const handleSuggestion = useCallback((text: string) => {
    void sendRef.current(text);
  }, []);

  // Handle Action Confirmation (stable identity for memoized rows)
  const handleConfirmAction = useCallback(async (messageId: string, action: ParsedAction, actionIndex = 0) => {
    const slot = `${messageId}:${actionIndex}`;
    const draft = messagesRef.current.find((m) => m.id === messageId)?.actionDrafts?.[actionIndex];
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

      if (autoSpeakRef.current) {
        speakRef.current("تم حفظ العملية بنجاح وتحديث رصيدك فوراً");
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
  }, []);

  const setActionDraft = useCallback((messageId: string, actionIndex: number, patch: Partial<{ type: string; category: string }>) => {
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
  }, []);

  const handleCancelAction = useCallback((messageId: string, actionIndex?: number) => {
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
  }, []);

  const handleSpeak = useCallback((m: Message) => {
    speakRef.current(m.content, m.id);
  }, []);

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
    <div className="glass-card flex flex-col h-[78dvh] min-h-[480px] max-h-[880px] overflow-hidden rounded-[28px]">
      {/* Header */}
      <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--sahby-line)] bg-[var(--sahby-surface)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 chat-avatar-ai relative rounded-2xl overflow-hidden shrink-0" aria-hidden="true">
            <Image src="/logo.svg" alt="" fill sizes="44px" className="object-contain p-1.5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-[15px] font-extrabold text-[var(--sahby-ink)] leading-tight">صاحبي</h2>
            <p className="text-[11px] text-[var(--sahby-muted)] flex items-center gap-1.5 mt-0.5">
              <span className="w-2 h-2 rounded-full bg-[var(--sahby-green)] animate-pulse shrink-0" aria-hidden="true" />
              <span className="truncate">متصل • بيرد بالعامية المصرية — كتابة وصوت وصور</span>
            </p>
          </div>
        </div>

        <button
          onClick={() => setAutoSpeak(!autoSpeak)}
          aria-pressed={autoSpeak}
          title={autoSpeak ? "إيقاف الرد الصوتي التلقائي" : "تشغيل الرد الصوتي التلقائي"}
          className={`flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-full border text-xs font-bold transition-all shrink-0 active:scale-95 ${
            autoSpeak
              ? "bg-[color-mix(in_srgb,var(--sahby-green)_14%,var(--sahby-surface))] border-[var(--sahby-green)] text-[var(--sahby-green)]"
              : "bg-[var(--sahby-surface-2)] border-[var(--sahby-line)] text-[var(--sahby-ink-soft)] hover:border-[var(--sahby-gold)]"
          }`}
        >
          {autoSpeak ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          <span className="hidden sm:inline">{autoSpeak ? "صوت تلقائي مُفعّل" : "صوت تلقائي"}</span>
        </button>
      </div>

      {/* Messages */}
      <div className="relative flex-1 min-h-0">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="h-full overflow-y-auto px-4 sm:px-6 py-5 space-y-2.5 bg-[var(--sahby-paper)]"
        >
          {messages.map((m, i) => (
            <ChatRow
              key={m.id}
              m={m}
              showAvatar={i === 0 || messages[i - 1]?.role !== m.role}
              isSpeaking={speakingId === m.id}
              confirmingSlot={confirmingId}
              onSpeak={handleSpeak}
              onConfirm={handleConfirmAction}
              onCancel={handleCancelAction}
              onDraftChange={setActionDraft}
              onSuggestion={handleSuggestion}
            />
          ))}

          {loading && (
            <div className="chat-msg-in flex justify-start gap-2.5" aria-live="polite">
              <div className="w-9 h-9 chat-avatar-ai relative rounded-2xl overflow-hidden shrink-0 mt-0.5" aria-hidden="true">
                <Image src="/logo.svg" alt="" fill sizes="36px" className="object-contain p-1.5" />
              </div>
              <div className="chat-bubble-assistant flex items-center gap-3 px-4 py-3">
                <span className="flex items-center gap-1.5" aria-hidden="true">
                  <span className="chat-typing-dot" />
                  <span className="chat-typing-dot" />
                  <span className="chat-typing-dot" />
                </span>
                <span className="text-xs text-[var(--sahby-muted)] font-semibold">{loadingPhrase}</span>
              </div>
            </div>
          )}
        </div>

        {showScrollDown && (
          <button
            onClick={scrollToBottom}
            aria-label="النزول لآخر الرسائل"
            title="النزول لآخر الرسائل"
            className="chat-msg-in absolute bottom-3 left-4 z-10 w-11 h-11 rounded-full bg-[var(--sahby-surface)] border border-[var(--sahby-line)] text-[var(--sahby-ink)] shadow-lg flex items-center justify-center hover:border-[var(--sahby-gold)] active:scale-95 transition"
          >
            <ArrowDown className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Notices (listening / failures — visible, dismissible, above composer) */}
      <div className="shrink-0 px-3 sm:px-4 space-y-2 pt-2 bg-[var(--sahby-paper)]">
        {isListening && (
          <div className="chat-notice-rose chat-msg-in rounded-2xl px-3.5 py-2 flex items-center justify-between gap-3">
            <p className="flex items-center gap-2 text-xs font-bold">
              <span className="w-2 h-2 rounded-full bg-[var(--sahby-danger)] animate-pulse shrink-0" aria-hidden="true" />
              <span>جاري الاستماع… تكلّم بالعامية (مثال: «سجل 50 جنيه بنزين»)</span>
            </p>
            <button
              onClick={toggleListening}
              className="min-h-[44px] px-3.5 -my-1.5 rounded-full bg-[var(--sahby-surface)] border border-[var(--sahby-line)] text-[11px] font-bold shrink-0 active:scale-95 transition"
            >
              إيقاف
            </button>
          </div>
        )}
        {actionNotice && (
          <div className="chat-notice-gold chat-msg-in rounded-2xl ps-3.5 pe-1.5 py-1 flex items-center justify-between gap-2">
            <span className="text-xs font-bold">{actionNotice}</span>
            <button
              onClick={() => setActionNotice(null)}
              aria-label="إغلاق التنبيه"
              className="w-11 h-11 rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--sahby-surface)]/60 active:scale-95 transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
        {voiceNotice && (
          <div className="chat-notice-gold chat-msg-in rounded-2xl ps-3.5 pe-1.5 py-1 flex items-center justify-between gap-2">
            <span className="text-xs font-bold">{voiceNotice}</span>
            <button
              onClick={() => setVoiceNotice(null)}
              aria-label="إغلاق تنبيه الصوت"
              className="w-11 h-11 rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--sahby-surface)]/60 active:scale-95 transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* Quick suggestion chips */}
      <div className="shrink-0 px-3 sm:px-4 pt-2.5 pb-1 bg-[var(--sahby-paper)] flex items-center gap-2 overflow-x-auto no-scrollbar [mask-image:linear-gradient(to_left,transparent_0,black_28px)]">
        {quickChips.map((chip) => (
          <button
            key={chip}
            onClick={() => sendMessage(chip)}
            className="chat-chip text-[12px] font-semibold px-4 min-h-[40px] rounded-full shrink-0"
          >
            {chip}
          </button>
        ))}
      </div>

      {/* Composer */}
      <div className="shrink-0 px-3 sm:px-4 pb-[max(0.85rem,env(safe-area-inset-bottom))] pt-1.5 bg-[var(--sahby-paper)]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage();
          }}
          className="chat-composer flex items-end gap-1.5 p-1.5"
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            aria-hidden="true"
            tabIndex={-1}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleScanFile(file);
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={loading}
            aria-label="صوّر فاتورة أو إيصال ويسجل تلقائياً"
            title="صوّر فاتورة أو إيصال ويسجل تلقائياً"
            className="w-11 h-11 rounded-full flex items-center justify-center shrink-0 text-[var(--sahby-ink-soft)] hover:bg-[var(--sahby-surface-2)] hover:text-[var(--sahby-gold)] transition disabled:opacity-40 active:scale-95"
          >
            <Camera className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={toggleListening}
            aria-label={isListening ? "إيقاف الاستماع" : "التحدث صوتياً للمساعد"}
            aria-pressed={isListening}
            title={isListening ? "إيقاف الاستماع" : "التحدث صوتياً للمساعد"}
            className={`relative w-11 h-11 rounded-full flex items-center justify-center shrink-0 transition active:scale-95 ${
              isListening
                ? "bg-[var(--sahby-danger)] text-[var(--sahby-surface)] shadow-lg"
                : "text-[var(--sahby-green)] hover:bg-[var(--sahby-surface-2)]"
            }`}
          >
            {isListening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            {isListening && (
              <span className="absolute top-1.5 end-1.5 w-2 h-2 rounded-full bg-[var(--sahby-surface)] animate-ping" aria-hidden="true" />
            )}
          </button>

          <textarea
            ref={textareaRef}
            value={input}
            rows={1}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                sendMessage();
              }
            }}
            placeholder={isListening ? "جاري الاستماع لصوتك..." : "اكتب رسالتك… أو الصق إشعار بنك"}
            aria-label="رسالتك للمساعد"
            className="flex-1 min-w-0 resize-none bg-transparent outline-none text-[15px] leading-6 text-[var(--sahby-ink)] placeholder:text-[var(--sahby-muted)] px-2 py-2.5 max-h-36"
          />

          <button
            type="submit"
            disabled={!input.trim() || loading}
            aria-label="إرسال"
            className="w-11 h-11 rounded-full bg-[var(--sahby-green)] text-[var(--sahby-surface)] hover:bg-[var(--sahby-green-2)] flex items-center justify-center transition-all disabled:opacity-35 disabled:hover:bg-[var(--sahby-green)] shadow-md shrink-0 active:scale-95"
          >
            <Send className="w-[18px] h-[18px] rotate-180" />
          </button>
        </form>
      </div>
    </div>
  );
}
