import { requireTenantUserId } from "./user-session";
import {
  searchKnowledgeDetailed,
  isFactSensitiveQuestion,
  buildKnowledgeNotice,
} from "./knowledge";
import type { AssistantResponse } from "./types";
import { handleLocalEgyptianQuery } from "./ai/local-parser";
import {
  mapHistoryToMessages,
  maybeSummarizeMemory,
  saveAiMessage,
} from "./ai/memory";
import { chatWithFallback, getAiProviderConfig } from "./ai/providers";
import { loadPersonaSettings } from "./ai/persona";
import { loadFinancialContext } from "./ai/context";
import { parseActionReply } from "./ai/actions";
import { buildSystemPrompt } from "./ai/prompts";

export type { ParsedAction, ParsedActionType, AssistantResponse, Account } from "./types";
export { getAiProviderConfig, getProviderChain, chatWithFallback } from "./ai/providers";
export type { AiProviderConfig, FallbackProvider, ChatFallbackResult } from "./ai/providers";
export {
  checkAiDailyLimit,
  getConversationHistory,
  getLatestMemorySummary,
  getUserMemoryNotes,
  saveAiMessage,
} from "./ai/memory";
export type { AiMessageRow, AiDailyLimitResult } from "./ai/memory";
export { normalizeArabic, parseArabicNumber } from "./ai/text";
export { computeNextDueDate, getObligationsOverview } from "./ai/obligations";
export type { ObligationsOverview } from "./ai/obligations";
export {
  getBudgetAlertsText,
  getHabitsText,
  getSmartBrief,
  getSpendingPaceInfo,
  updateHabitsWithAction,
} from "./ai/insights";
export { parseActionReply, splitAssistantRequests, notificationToAction } from "./ai/actions";
export { loadFinancialContext, type FinancialContext, type FinancialContextDeps } from "./ai/context";
export { analyzeReceiptImage } from "./ai/scan";
export { handleLocalEgyptianQuery } from "./ai/local-parser";

export async function processAssistantMessage(userPrompt: string, userId: number): Promise<AssistantResponse> {
  userId = requireTenantUserId(userId);
  // Per-request timing instrumentation (PR-36, durations only — no content):
  // local vs RAG vs financial-context vs persona vs model generation, so
  // latency attribution is measured before any model change is considered.
  const requestId = crypto.randomUUID();
  const tStart = Date.now();
  const timings: Record<string, number> = {};
  const logTimings = (outcome: string) =>
    console.info(
      JSON.stringify({
        event: "assistant_stage_timing",
        requestId,
        outcome,
        ...timings,
        totalMs: Date.now() - tStart,
      })
    );
  const config = await getAiProviderConfig(userId);

  // Persist the user's message so we can keep a conversation memory
  await saveAiMessage(userId, "user", userPrompt);

  // FAST PATH: RUN THE LOCAL PARSER FIRST — instant & deterministic for the
  // ~20 known intents (expense/income/transfer, debts, goals, bills, budgets,
  // delete/correct, notifications, briefs, pace, alerts). Only free-form
  // questions fall through to the LLM.
  const tLocal = Date.now();
  const localResult = await handleLocalEgyptianQuery(userPrompt, userId);
  timings.localMs = Date.now() - tLocal;
  if (!localResult.unhandledByLocal) {
    if (localResult.text) await saveAiMessage(userId, "assistant", localResult.text);
    logTimings("local");
    return localResult;
  }

  let result: AssistantResponse = localResult;

  // RAG: retrieve relevant knowledge chunks for this question — used both in
  // the LLM system prompt AND appended to the local reply when no key exists.
  // Failures are logged inside searchKnowledgeDetailed (stage+requestId) and
  // surface here as ok=false → for fact-sensitive questions the assistant
  // states it could not verify instead of guessing a fee/limit/rate.
  const tRag = Date.now();
  const rag = await searchKnowledgeDetailed(userPrompt, 4, { requestId });
  timings.ragMs = Date.now() - tRag;
  const knowledgeHits = rag.hits;
  const knowledgeBlock = knowledgeHits.length
    ? `\n\n📚 من قاعدة المعرفة:\n${knowledgeHits
        .map((h) => `• [${h.title}] ${h.content}`)
        .join("\n")}`
    : "";
  const knowledgeNotice = buildKnowledgeNotice(
    isFactSensitiveQuestion(userPrompt),
    rag.ok && knowledgeHits.length > 0
  );

  if (!config.apiKey) {
    // No LLM configured → keep the friendly local reply + knowledge hits
    // (+ an explicit cannot-verify note for fact-sensitive questions).
    result = {
      text: `${localResult.text}${knowledgeBlock}${knowledgeNotice ? `\n\n⚠️ ${knowledgeNotice.userNotice}` : ""}`,
    };
  } else {
    let outcome = "llm";
    try {
      // Financial context (PR-37): all independent tenant reads launched
      // together via loadFinancialContext (lib/ai/context.ts) — same rows
      // as the old sequential assembly, one tight snapshot. Persona loads
      // concurrently (independent system_settings read).
      const tContext = Date.now();
      const tPersona = Date.now();
      let personaMs = 0;
      const personaPromise = loadPersonaSettings().then((p) => {
        personaMs = Date.now() - tPersona;
        return p;
      });
      personaPromise.catch(() => {}); // critical branch may never await it
      const ctx = await loadFinancialContext(userId, requestId);
      timings.contextMs = Date.now() - tContext;

      if (ctx.criticalFailure) {
        // Balances/summaries could not be read: NEVER quote a stale or
        // zeroed value as current. Say so plainly and skip the model.
        outcome = "context-unavailable";
        const what =
          ctx.criticalFailure === "accounts"
            ? "أرصدتك الحالية"
            : ctx.criticalFailure === "today"
              ? "ملخص اليوم"
              : "ملخص الشهر";
        result = {
          text:
            `مقدرتش أقرأ ${what} من قاعدة البيانات دلوقتي، فمش هعرض عليك أي رقم باعتباره الحالي. ` +
            `جرّب تاني بعد لحظة — بياناتك مسجلة ومحفوظة زي ما هي.` +
            `${knowledgeBlock}${knowledgeNotice ? `\n\n⚠️ ${knowledgeNotice.userNotice}` : ""}`,
        };
      } else {
      const { assistantName, customPersona, aiTone } = await personaPromise;
      timings.personaMs = personaMs;

      const systemPrompt = buildSystemPrompt({
        assistantName,
        today: ctx.today, accounts: ctx.accounts, month: ctx.month,
        topExpenses: ctx.topExpenses, recent: ctx.recent, obligations: ctx.obligations,
        budgetAlertsText: ctx.budgetAlertsText, paceInfo: ctx.paceInfo, habitsText: ctx.habitsText,
        upcomingBills: ctx.upcomingBills,
        debtsList: ctx.debtsList, goalsList: ctx.goalsList,
        memorySummary: ctx.memorySummary, userMemoryNotes: ctx.userMemoryNotes, knowledgeHits,
        knowledgeNotice: knowledgeNotice?.promptNotice,
        unavailableSections: ctx.unavailableSections,
        customPersona, aiTone,
      });
      const chatMessages = [
        { role: "system" as const, content: systemPrompt },
        ...mapHistoryToMessages(ctx.history),
        { role: "user" as const, content: userPrompt },
      ];

      // Provider chain: primary first, then admin-configured fallbacks when
      // the primary's credits/quota run out.
      const tModel = Date.now();
      const { content, usedProvider, usedModel } = await chatWithFallback({
        userId,
        messages: chatMessages,
        maxTokens: 800,
        temperature: 0.3,
      });
      timings.modelMs = Date.now() - tModel;

      // Check for ACTION_JSON (parses both old & new action types)
      result = parseActionReply(content, ctx.accounts);

      // Transparency: note when a fallback provider served the request.
      if (usedProvider !== config.provider && result.text) {
        result = {
          ...result,
          text: `${result.text}\n\n🔄 رد عليك عبر ${usedProvider} (${usedModel}) بعد ما المزود الأساسي (${config.provider}) ما قدرش يخدم.`,
        };
      }
      }
    } catch (error) {
      console.error("All AI providers failed, falling back to local Egyptian parser", error);
      const msg = error instanceof Error ? error.message : "";
      // Detect chain-wide failure (credits/quota/bad keys) so the user knows
      // why the AI isn't reasoning
      const baseText = /كل المساعدين فشلوا|401|402|credits|quota|insufficient|payment|unauthorized/i.test(msg)
        ? `${localResult.text}\n\n⚠️ ملحوظة صغيرة: كل المساعدين المهيأين خلص كريديتهم أو فيه مشكلة في المفاتيح حالياً. كل حاجة ماشية تمام على بالمساعد المحلي في أثناء كده. 💪`
        : localResult.text;
      result = {
        text: `${baseText}${knowledgeBlock}${knowledgeNotice ? `\n\n⚠️ ${knowledgeNotice.userNotice}` : ""}`,
      };
    }
    timings.ragOk = rag.ok ? 1 : 0;
    logTimings(config.apiKey ? outcome : "no-key-knowledge");
  }

  // Persist the assistant reply so memory keeps the full conversation
  if (result.text) {
    await saveAiMessage(userId, "assistant", result.text);
  }

  // Big long-term memory: condense piled-up turns into the rolling summary
  // (best-effort, runs rarely — only every ~40 turns and only with a key)
  await maybeSummarizeMemory(userId).catch(() => {});

  return result;
}
