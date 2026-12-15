import { getAccounts } from "../finance";
import { requireTenantUserId } from "../user-session";
import type { AssistantResponse } from "../types";
import { splitAssistantRequests } from "./actions";
import { normalizeArabic } from "./text";
import { handleBalanceProjectionIntent } from "./intents/projection";
import { handleGamEyaIntent } from "./intents/gamEya";
import { handleMoneyIntents } from "./intents/money";
import { handleManageIntents } from "./intents/manage";
import { handleDebtIntents } from "./intents/debts";
import { handlePlanningIntents } from "./intents/planning";
import { handleQueryIntents } from "./intents/queries";
import { executePlannedRequests } from "./intents/planner";
import type { LocalParserContext } from "./intents/shared";

// Local Egyptian Arabic Parser & Financial Query Engine — orchestrator.
// Intent handlers live in lib/ai/intents/* and run in the SAME order as the
// original monolith (first non-null wins), preserving behavior exactly.
export async function handleLocalEgyptianQuery(
  userPrompt: string,
  userId: number,
  _depth = 0
): Promise<AssistantResponse> {
  userId = requireTenantUserId(userId);

  // MULTI-REQUEST: handle every request in the message, each with its own
  // action card. Previously only the first was returned and the rest were
  // silently lost (the owner's report).
  if (_depth === 0) {
    const segments = splitAssistantRequests(userPrompt);
    if (segments.length > 1) {
      // Request Planner: sequential, failure-isolated. One bad segment
      // never loses or re-executes the successful ones.
      const planned = await executePlannedRequests(segments, (seg) =>
        handleLocalEgyptianQuery(seg, userId, 1)
      );
      const actions = planned.flatMap((p) => p.actions);
      const requestResults = planned.map((p) => ({
        segment: p.segment,
        status: p.status,
        text: p.text,
      }));
      if (actions.length > 0) {
        return {
          text: planned
            .map((p, i) => `${i + 1}) ${p.status === "failed" ? `تعذر تنفيذ الطلب ده (${p.error || "خطأ غير متوقع"})` : p.text}`)
            .join("\n\n"),
          actions,
          requestResults,
        };
      }
      if (planned.every((p) => p.status === "unhandled")) {
        return { text: userPrompt, unhandledByLocal: true, requestResults };
      }
      return {
        text: planned.map((p) => p.text).filter(Boolean).join("\n\n"),
        requestResults,
      };
    }
  }

  const rawQuery = userPrompt.trim();
  const query = normalizeArabic(rawQuery);
  const accounts = await getAccounts(userId);
  const cashAcc = accounts.find((a) => a.name.includes("كاش") && !a.name.includes("فودافون")) || accounts[0];
  const bankAcc = accounts.find((a) => a.name.includes("بنك")) || accounts[1];
  const vfAcc = accounts.find((a) => a.name.includes("فودافون")) || accounts[2];

  const hasRecurrenceHint = /كل\s*شهر|شهري|شهرية|دورية|يوم\s*[0-9٠-٩]{1,2}/i.test(query);

  const ctx: LocalParserContext = {
    rawQuery, query, accounts, cashAcc, bankAcc, vfAcc, hasRecurrenceHint, userId,
  };

  for (const handler of [
    handleBalanceProjectionIntent,
    handleGamEyaIntent,
    handleMoneyIntents,
    handleManageIntents,
    handleDebtIntents,
    handlePlanningIntents,
    handleQueryIntents,
  ]) {
    const result = await handler(ctx);
    if (result) return result;
  }

  return { text: rawQuery, unhandledByLocal: true };
}
