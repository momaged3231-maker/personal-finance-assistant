"use client";

import { useState, useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";
import {
  Bot,
  Send,
  User,
  Sparkles,
  Loader2,
  CheckCircle2,
  XCircle,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Camera,
} from "lucide-react";
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, ParsedAction, formatEgp } from "@/lib/types";
import { pickArabicVoice, chunkForSpeech, recognitionErrorMessage, microphoneErrorMessage } from "@/lib/voice";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  action?: ParsedAction;
  /** Several requests in one message — each confirmed/saved independently. */
  actions?: ParsedAction[];
  actionStatus?: "pending" | "confirmed" | "cancelled";
  actionStatuses?: Record<number, "pending" | "confirmed" | "cancelled">;
  /** User-adjusted type/category per action card before confirming. */
  actionDrafts?: Record<number, { type: string; category: string }>;
  createdAt: string;
}

export default function ChatBox() {
  const searchParams = useSearchParams();
  const initialQuery = searchParams.get("q");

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

  // Voice recognition and speech synthesis state
  const [isListening, setIsListening] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  // Invalidates queued utterance callbacks when speech is cancelled/replaced.
  const speakTokenRef = useRef(0);

  const loadingPhrases = ["بجهز ردك...", "بقرأ حساباتك...", "بفكر في إجابة..."];
  const [loadingPhrase, setLoadingPhrase] = useState(loadingPhrases[0]);
  const [loadingTick, setLoadingTick] = useState(0);
  useEffect(() => {
    if (!loading) {
      setLoadingPhrase(loadingPhrases[0]);
      setLoadingTick(0);
      return;
    }
    const t = setInterval(() => setLoadingTick((c) => c + 1), 650);
    return () => clearInterval(t);
  }, [loading]);
  useEffect(() => {
    setLoadingPhrase(loadingPhrases[loadingTick % loadingPhrases.length]);
  }, [loadingTick]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recognitionRef = useRef<any>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Initialize Speech Recognition (Web Speech API)
  useEffect(() => {
    if (typeof window !== "undefined") {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (SpeechRecognition) {
        const recognition = new SpeechRecognition();
        recognition.continuous = false;
        recognition.interimResults = true;
        recognition.lang = "ar-EG"; // Arabic (Egypt)

        recognition.onstart = () => {
          setIsListening(true);
        };

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        recognition.onresult = (event: any) => {
          let transcript = "";
          for (let i = 0; i < event.results.length; i++) {
            transcript += event.results[i][0].transcript;
          }
          setInput(transcript);
        };

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        recognition.onerror = (event: any) => {
          console.error("Speech recognition error:", event.error);
          setIsListening(false);
          const message = recognitionErrorMessage(String(event.error || ""));
          if (message) setVoiceNotice(message);
        };

        recognition.onend = () => {
          setIsListening(false);
        };

        recognitionRef.current = recognition;
      }
    }
  }, []);

  // Device voices load asynchronously — refresh the cache when they arrive.
  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const loadVoices = () => {
      voicesRef.current = window.speechSynthesis.getVoices();
    };
    loadVoices();
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
  }, []);

  async function toggleListening() {
    if (!recognitionRef.current) {
      setVoiceNotice("الإدخال الصوتي غير مدعوم في هذا المتصفح — استخدم Chrome أو Edge للتعرف على الصوت");
      return;
    }
    setVoiceNotice(null);

    if (isListening) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    try {
      // Mic-permission preflight: a site whose permission was previously
      // denied fails SpeechRecognition silently ("not-allowed", no prompt).
      // Requesting the mic explicitly in this click handler reliably
      // re-prompts when allowed, and names the exact remedy when blocked.
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
      }
      recognitionRef.current.start();
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      console.error("Failed to start speech recognition", err);
      if (name === "InvalidStateError") return; // already listening
      setVoiceNotice(microphoneErrorMessage(name));
    }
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

  // Text to Speech: pick a real Arabic device voice (a lang tag alone often
  // yields silence) and queue the reply in chunks (Chromium cuts off very
  // long single utterances). Failures are shown to the user, not swallowed.
  function speakText(text: string, msgId?: string) {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setVoiceNotice("النطق الصوتي غير مدعوم في هذا المتصفح — جرّب Chrome أو Edge");
      return;
    }

    if (speakingId && speakingId === msgId) {
      speakTokenRef.current += 1;
      window.speechSynthesis.cancel();
      setSpeakingId(null);
      return;
    }
    if (speakingId) {
      speakTokenRef.current += 1;
      window.speechSynthesis.cancel();
      setSpeakingId(null);
    }

    const clean = text
      .replace(/[*_#•]/g, "")
      .replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, "")
      .trim();
    if (!clean) return;

    const freshVoices = window.speechSynthesis.getVoices();
    if (freshVoices.length) voicesRef.current = freshVoices;
    const voice = pickArabicVoice(voicesRef.current);
    const chunks = chunkForSpeech(clean);
    const token = ++speakTokenRef.current;

    if (msgId) setSpeakingId(msgId);
    setVoiceNotice(null);

    let idx = 0;
    const speakNext = () => {
      if (token !== speakTokenRef.current) return; // cancelled or replaced
      if (idx >= chunks.length) {
        setSpeakingId(null);
        return;
      }
      const utterance = new SpeechSynthesisUtterance(chunks[idx]);
      idx += 1;
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      } else {
        utterance.lang = "ar-SA";
      }
      utterance.rate = 1.0;
      utterance.onend = () => {
        if (token === speakTokenRef.current) speakNext();
      };
      utterance.onerror = () => {
        if (token !== speakTokenRef.current) return;
        setSpeakingId(null);
        setVoiceNotice(
          "تعذر تشغيل الصوت على هذا الجهاز — تأكد من تثبيت صوت عربي (إعدادات الجهاز ← النطق/اللغة) ثم حاول مرة أخرى"
        );
      };
      window.speechSynthesis.speak(utterance);
    };
    speakNext();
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

  // Load remembered conversation from the server (memory) when the page opens
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/assistant");
        if (!res.ok) return;
        const data = await res.json();
        const history: Array<{ role: "user" | "assistant"; content: string }> = data.history || [];
        if (!active || history.length === 0) return;

        const loaded: Message[] = history.map((h, i) => ({
          id: "h-" + i + "-" + Date.now(),
          role: h.role,
          content: h.content,
          createdAt: new Date().toLocaleTimeString("ar-EG", {
            hour: "2-digit",
            minute: "2-digit",
          }),
        }));
        setMessages(loaded);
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
      const incomingActions: ParsedAction[] = Array.isArray(data.actions) && data.actions.length > 0
        ? data.actions
        : data.action
          ? [data.action]
          : [];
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
    const effectiveAction: ParsedAction = draft
      ? { ...action, type: draft.type as ParsedAction["type"], category: draft.category }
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
      alert(e instanceof Error ? e.message : "فشل الحفظ");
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

  const actionTypeLabel = (type: string): string => {
    const map: Record<string, string> = {
      expense: "مصروف",
      income: "دخل",
      transfer: "تحويل",
      debt_create: "دين جديد",
      debt_payment: "دفعة دين",
      debt_delete: "حذف دين",
      savings_goal_create: "هدف ادخار",
      savings_deposit: "إيداع هدف",
      savings_goal_delete: "حذف هدف",
      bill_create: "فاتورة دورية",
      budget_set: "حد ميزانية",
      transaction_delete: "حذف عملية",
      transaction_update: "تصحيح عملية",
    };
    return map[type] || "عملية";
  };

  const actionTypeColor = (type: string): string => {
    if (type === "expense") return "bg-rose-500/20 text-rose-400";
    if (type === "income") return "bg-emerald-500/20 text-emerald-400";
    if (type === "transfer") return "bg-blue-500/20 text-blue-400";
    return "bg-indigo-500/20 text-indigo-300";
  };

  const actionAmountLabel = (type: string): string => {
    if (type === "savings_goal_create") return "الهدف المطلوب";
    if (type === "budget_set") return "الحد الشهري";
    return "المبلغ";
  };

  const NO_AMOUNT_TYPES = new Set([
    "transaction_delete",
    "savings_goal_delete",
    "debt_delete",
  ]);
  const SHOW_ACCOUNT_TYPES = new Set([
    "expense",
    "income",
    "transfer",
    "debt_payment",
    "savings_deposit",
  ]);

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
                  if (status !== "pending") return null;
                  const slot = m.id + ":" + idx;
                  const draft = m.actionDrafts?.[idx];
                  const effType = draft?.type || a.type;
                  const effCategory = draft?.category || a.category;
                  const isMoneyTx = a.type === "expense" || a.type === "income";
                  const baseCats = (effType === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES) as readonly string[];
                  const catOptions = baseCats.includes(effCategory) ? [...baseCats] : [effCategory, ...baseCats];
                  return (
                    <div
                      key={m.id + "-action-" + idx}
                      className="mt-3 p-3.5 rounded-2xl bg-slate-950/80 border border-indigo-500/40 space-y-3"
                    >
                      <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-800">
                        <span className="font-bold text-indigo-300 flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5" />
                          {m.actions && m.actions.length > 1
                            ? `طلب ${idx + 1} من ${m.actions.length}`
                            : a.type === "transaction_delete" ||
                              a.type === "debt_delete" ||
                              a.type === "savings_goal_delete"
                            ? "طلب حذف"
                            : a.type === "transaction_update"
                            ? "اقتراح تعديل"
                            : "طلب تسجيل عملية مالية"}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md font-bold text-[10px] ${actionTypeColor(a.type)}`}
                        >
                          {actionTypeLabel(a.type)}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-xs">
                        {!NO_AMOUNT_TYPES.has(a.type) &&
                          !(a.type === "transaction_update" && a.amount === 0) && (
                            <div>
                              <span className="text-slate-400 block text-[10px]">
                                {actionAmountLabel(a.type)}:
                              </span>
                              <span className="font-black text-white text-base">
                                {formatEgp(
                                  a.type === "savings_goal_create"
                                    ? a.targetAmount || a.amount
                                    : a.amount
                                )}
                              </span>
                            </div>
                          )}
                        <div>
                          <span className="text-slate-400 block text-[10px]">الوصف:</span>
                          <span className="font-bold text-slate-200">{a.description}</span>
                        </div>
                        {SHOW_ACCOUNT_TYPES.has(a.type) && (
                          <div>
                            <span className="text-slate-400 block text-[10px]">الحساب:</span>
                            <span className="font-semibold text-slate-300">
                              {a.type === "transfer"
                                ? `${a.accountName} ➔ ${a.toAccountName}`
                                : a.accountName}
                            </span>
                          </div>
                        )}
                        <div>
                          <span className="text-slate-400 block text-[10px]">التصنيف:</span>
                          {isMoneyTx ? (
                            <select
                              value={effCategory}
                              onChange={(e) => setActionDraft(m.id, idx, { category: e.target.value })}
                              aria-label="تصنيف العملية"
                              className="w-full mt-1 px-2 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-100 text-xs font-bold focus:outline-none focus:border-emerald-500 min-h-[36px]"
                            >
                              {catOptions.map((c) => (
                                <option key={c} value={c}>{c}</option>
                              ))}
                            </select>
                          ) : (
                            <span className="font-semibold text-slate-300">{a.category}</span>
                          )}
                        </div>
                      </div>

                      {isMoneyTx && (
                        <div className="flex items-center gap-2">
                          <label className="text-[11px] font-bold text-slate-300 shrink-0" htmlFor={slot + "-type"}>
                            النوع:
                          </label>
                          <select
                            id={slot + "-type"}
                            value={effType}
                            onChange={(e) => {
                              const t = e.target.value;
                              setActionDraft(m.id, idx, {
                                type: t,
                                category: t === "income" ? "دخل إضافي" : "أخرى",
                              });
                            }}
                            aria-label="نوع العملية: مصروف أم دخل"
                            className="flex-1 px-2 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-100 text-xs font-bold focus:outline-none focus:border-emerald-500 min-h-[36px]"
                          >
                            <option value="expense">مصروف</option>
                            <option value="income">دخل</option>
                          </select>
                        </div>
                      )}

                      {a.needsTypeConfirmation && (
                        <p className="text-[11px] font-bold text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2.5 py-1.5">
                          ⚠️ ده مصروف ولا دخل؟ اختار النوع والتصنيف قبل الحفظ.
                        </p>
                      )}

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          onClick={() => handleConfirmAction(m.id, a, idx)}
                          disabled={confirmingId === slot}
                          className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md shadow-emerald-600/20 transition-all disabled:opacity-50 min-h-[44px]"
                        >
                          {confirmingId === slot ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {["transaction_delete", "debt_delete", "savings_goal_delete", "transaction_update"].includes(a.type)
                              ? "تأكيد"
                              : "تأكيد وتسجيل الآن"}
                          </span>
                        </button>
                        <button
                          onClick={() => handleCancelAction(m.id, idx)}
                          disabled={confirmingId === slot}
                          className="flex items-center justify-center gap-1 py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs border border-slate-700 transition-colors min-h-[44px]"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>إلغاء</span>
                        </button>
                      </div>
                    </div>
                  );
                })}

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
