import {
  getAccounts,
  getDailySummary,
  getMonthlySummary,
  getDebts,
  getSavingsGoals,
  getExpenseCategoriesBreakdown,
  getSettings,
  getSystemSettings,
  getRecentTransactions,
} from "./finance";
import { getUpcomingBills } from "./bills";
import { requireTenantUserId } from "./user-session";
import { searchKnowledge } from "./knowledge";
import type { AssistantResponse } from "./types";
import { handleLocalEgyptianQuery } from "./ai/local-parser";
import {
  getConversationHistory,
  getLatestMemorySummary,
  getUserMemoryNotes,
  mapHistoryToMessages,
  maybeSummarizeMemory,
  saveAiMessage,
} from "./ai/memory";
import { getObligationsOverview } from "./ai/obligations";
import { chatWithFallback, getAiProviderConfig, getAiConfigOwnerId } from "./ai/providers";
import { getBudgetAlertsText, getHabitsText, getSpendingPaceInfo } from "./ai/insights";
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
export { analyzeReceiptImage } from "./ai/scan";
export { handleLocalEgyptianQuery } from "./ai/local-parser";

export async function processAssistantMessage(userPrompt: string, userId: number): Promise<AssistantResponse> {
  userId = requireTenantUserId(userId);
  const config = await getAiProviderConfig(userId);

  // Persist the user's message so we can keep a conversation memory
  await saveAiMessage(userId, "user", userPrompt);

  // FAST PATH: RUN THE LOCAL PARSER FIRST — instant & deterministic for the
  // ~20 known intents (expense/income/transfer, debts, goals, bills, budgets,
  // delete/correct, notifications, briefs, pace, alerts). Only free-form
  // questions fall through to the LLM.
  const localResult = await handleLocalEgyptianQuery(userPrompt, userId);
  if (!localResult.unhandledByLocal) {
    if (localResult.text) await saveAiMessage(userId, "assistant", localResult.text);
    return localResult;
  }

  let result: AssistantResponse = localResult;

  // RAG: retrieve relevant knowledge chunks for this question — used both in
  // the LLM system prompt AND appended to the local reply when no key exists.
  const knowledgeHits = await searchKnowledge(userPrompt, 4);
  const knowledgeBlock = knowledgeHits.length
    ? `\n\n📚 من قاعدة المعرفة:\n${knowledgeHits
        .map((h: { title: string; content: string }) => `• [${h.title}] ${h.content}`)
        .join("\n")}`
    : "";

  if (!config.apiKey) {
    // No LLM configured → keep the friendly local reply + knowledge hits
    if (knowledgeBlock) {
      result = { text: `${localResult.text}${knowledgeBlock}` };
    }
  } else {
    try {
      const accounts = await getAccounts(userId);
      const today = await getDailySummary(undefined, userId);
      const month = await getMonthlySummary(undefined, userId);
      const topExpenses = await getExpenseCategoriesBreakdown(undefined, userId);
      const recent = await getRecentTransactions(5, userId);
      const obligations = await getObligationsOverview(userId);
      const budgetAlerts = await getBudgetAlertsText(userId);
      const paceInfo = await getSpendingPaceInfo(userId);
      const habitsText = await getHabitsText(userId);
      const upcomingBills = await getUpcomingBills(userId, 30);
      const debtsList = await getDebts(userId);
      const goalsList = await getSavingsGoals(userId);
      // Load previous conversation turns for memory (wider window for big memory)
      const history = await getConversationHistory(userId, 50);
      // Long-term memory: rolling summary + the user's own notes
      const memorySummary = await getLatestMemorySummary(userId);
      const userMemoryNotes = await getUserMemoryNotes(userId);

      // Persona: platform-owned (system_settings first, legacy admin row as
      // fallback) — name, custom instructions and tone are injected below.
      const sysSettings = await getSystemSettings().catch(() => ({} as Record<string, string>));
      const adminSettings = await getSettings(await getAiConfigOwnerId(userId));
      const assistantName = sysSettings.assistant_name || adminSettings.assistant_name || "صحبي";
      const customPersona = String(sysSettings.assistant_persona || adminSettings.assistant_persona || "").trim();
      const aiTone = String(sysSettings.ai_tone || adminSettings.ai_tone || "").trim();

      const systemPrompt = buildSystemPrompt({
        assistantName, today, accounts, month, topExpenses, recent, obligations,
        budgetAlertsText: budgetAlerts.text, paceInfo, habitsText, upcomingBills,
        debtsList, goalsList, memorySummary, userMemoryNotes, knowledgeHits,
        customPersona, aiTone,
      });
      const chatMessages = [
        { role: "system" as const, content: systemPrompt },
        ...mapHistoryToMessages(history),
        { role: "user" as const, content: userPrompt },
      ];

      // Provider chain: primary first, then admin-configured fallbacks when
      // the primary's credits/quota run out.
      const { content, usedProvider, usedModel } = await chatWithFallback({
        userId,
        messages: chatMessages,
        maxTokens: 800,
        temperature: 0.3,
      });

      // Check for ACTION_JSON (parses both old & new action types)
      result = parseActionReply(content, accounts);

      // Transparency: note when a fallback provider served the request.
      if (usedProvider !== config.provider && result.text) {
        result = {
          ...result,
          text: `${result.text}\n\n🔄 رد عليك عبر ${usedProvider} (${usedModel}) بعد ما المزود الأساسي (${config.provider}) ما قدرش يخدم.`,
        };
      }
    } catch (error) {
      console.error("All AI providers failed, falling back to local Egyptian parser", error);
      const msg = error instanceof Error ? error.message : "";
      // Detect chain-wide failure (credits/quota/bad keys) so the user knows
      // why the AI isn't reasoning
      const baseText = /كل المساعدين فشلوا|401|402|credits|quota|insufficient|payment|unauthorized/i.test(msg)
        ? `${localResult.text}\n\n⚠️ ملحوظة صغيرة: كل المساعدين المهيأين خلص كريديتهم أو فيه مشكلة في المفاتيح حالياً. كل حاجة ماشية تمام على بالمساعد المحلي في أثناء كده. 💪`
        : localResult.text;
      result = { text: knowledgeBlock ? `${baseText}${knowledgeBlock}` : baseText };
    }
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
