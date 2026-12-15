import {
  getAccounts,
  getDailySummary,
  getMonthlySummary,
  getExpenseCategoriesBreakdown,
  getRecentTransactions,
  getDebts,
  getSavingsGoals,
  getTodayDateString,
} from "../finance";
import { getActiveRecurringBills, computeUpcomingBills } from "../bills";
import { requireTenantUserId } from "../user-session";
import {
  getBudgetAlertsText,
  getSpendingPaceInfo,
  getHabitsText,
} from "./insights";
import {
  getConversationHistory,
  getLatestMemorySummary,
  getUserMemoryNotes,
  type AiMessageRow,
} from "./memory";
import { computeObligationsOverview, type ObligationsOverview } from "./obligations";

// Parallel financial-context loader (PR-37).
//
// All independent tenant reads are LAUNCHED together (Promise.allSettled),
// so the whole context is a tight snapshot from one moment instead of a
// 7.5s sequential sweep — and prompt values are derived from those very
// rows (obligations/upcoming-bills/pace), eliminating the old duplicate
// fetches that could diverge between sections.
//
// Snapshot semantics (reviewed in PR-38): these parallel PostgREST reads
// are separate statements, NOT one REPEATABLE READ transaction — Postgres
// does not give them a shared snapshot, so a write landing mid-window
// (~0.1–1s after PR-37, vs a 7.5s sequential sweep before) could still
// split cross-table sections (e.g. transactions vs debts). What IS
// guaranteed: every derived section (obligations/upcoming/pace) is
// computed from the exact rows fetched here, never re-read. A single-RPC
// transactional snapshot is the follow-up if a real inconsistency is ever
// observed; none has been (owner review, PR-38).
//
// Failure policy:
// - Critical sections (accounts/today/month): failure marks
//   criticalFailure; the caller must NOT let the model quote balances or
//   summaries as current — it answers with an explicit cannot-read reply.
// - Optional sections: failure degrades that section only, is logged
//   (stage + requestId + error type, never row data), and is listed in
//   unavailableSections so the prompt never presents it as zero/absent.
// - Prompt assembly order is unchanged (system prompt builder is pure).

export type CriticalSection = "accounts" | "today" | "month";

export interface FinancialContextDeps {
  getAccounts: typeof getAccounts;
  getDailySummary: typeof getDailySummary;
  getMonthlySummary: typeof getMonthlySummary;
  getExpenseCategoriesBreakdown: typeof getExpenseCategoriesBreakdown;
  getRecentTransactions: typeof getRecentTransactions;
  getDebts: typeof getDebts;
  getSavingsGoals: typeof getSavingsGoals;
  getActiveRecurringBills: typeof getActiveRecurringBills;
  getBudgetAlertsText: typeof getBudgetAlertsText;
  getSpendingPaceInfo: typeof getSpendingPaceInfo;
  getHabitsText: typeof getHabitsText;
  getConversationHistory: typeof getConversationHistory;
  getLatestMemorySummary: typeof getLatestMemorySummary;
  getUserMemoryNotes: typeof getUserMemoryNotes;
}

export const realFinancialContextDeps: FinancialContextDeps = {
  getAccounts,
  getDailySummary,
  getMonthlySummary,
  getExpenseCategoriesBreakdown,
  getRecentTransactions,
  getDebts,
  getSavingsGoals,
  getActiveRecurringBills,
  getBudgetAlertsText,
  getSpendingPaceInfo,
  getHabitsText,
  getConversationHistory,
  getLatestMemorySummary,
  getUserMemoryNotes,
};

export interface FinancialContext {
  accounts: Awaited<ReturnType<typeof getAccounts>>;
  today: Awaited<ReturnType<typeof getDailySummary>>;
  month: Awaited<ReturnType<typeof getMonthlySummary>>;
  topExpenses: Awaited<ReturnType<typeof getExpenseCategoriesBreakdown>>;
  recent: Awaited<ReturnType<typeof getRecentTransactions>>;
  obligations: ObligationsOverview;
  budgetAlertsText: string;
  paceInfo: string;
  habitsText: string;
  upcomingBills: ReturnType<typeof computeUpcomingBills>;
  debtsList: Awaited<ReturnType<typeof getDebts>> | null;
  goalsList: Awaited<ReturnType<typeof getSavingsGoals>> | null;
  history: AiMessageRow[];
  memorySummary: Awaited<ReturnType<typeof getLatestMemorySummary>>;
  userMemoryNotes: string;
  failedSections: string[];
  unavailableSections: string[];
  criticalFailure: CriticalSection | null;
}

const SECTION_LABELS: Record<string, string> = {
  accounts: "الأرصدة",
  today: "ملخص اليوم",
  month: "ملخص الشهر",
  topExpenses: "أعلى التصنيفات",
  recent: "آخر العمليات",
  debts: "الديون",
  goals: "أهداف الادخار",
  activeBills: "الفواتير الدورية",
  upcomingBills: "الفواتير القادمة",
  obligations: "الالتزامات والمتاح بعدها",
  budgetAlerts: "تنبيهات الميزانية",
  pace: "وتيرة الصرف",
  habits: "عادات الصرف",
  history: "سجل المحادثة",
  memorySummary: "ذاكرة المحادثات",
  userMemoryNotes: "ملاحظات المستخدم",
};

function logSectionFailure(section: string, requestId: string, error: unknown): void {
  const e = error instanceof Error ? error : new Error(String(error));
  console.error(
    JSON.stringify({
      event: "financial_context_section_failed",
      stage: "context_section",
      requestId,
      section,
      errorName: e.name,
      errorMessage: e.message.slice(0, 200),
    })
  );
}

export async function loadFinancialContext(
  userId: number,
  requestId: string,
  deps: FinancialContextDeps = realFinancialContextDeps
): Promise<FinancialContext> {
  userId = requireTenantUserId(userId);

  const start = <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return Promise.resolve(fn());
    } catch (e) {
      return Promise.reject(e);
    }
  };

  // Every independent read is launched NOW, before any await (PR-37
  // snapshot window). Fixed task order = deterministic result assembly.
  const taskDefs = [
    ["accounts", () => deps.getAccounts(userId)],
    ["today", () => deps.getDailySummary(undefined, userId)],
    ["month", () => deps.getMonthlySummary(undefined, userId)],
    ["topExpenses", () => deps.getExpenseCategoriesBreakdown(undefined, userId)],
    ["recent", () => deps.getRecentTransactions(5, userId)],
    ["debts", () => deps.getDebts(userId)],
    ["goals", () => deps.getSavingsGoals(userId)],
    ["activeBills", () => deps.getActiveRecurringBills(userId)],
    ["budgetAlerts", () => deps.getBudgetAlertsText(userId)],
    ["habits", () => deps.getHabitsText(userId)],
    ["history", () => deps.getConversationHistory(userId, 50)],
    ["memorySummary", () => deps.getLatestMemorySummary(userId)],
    ["userMemoryNotes", () => deps.getUserMemoryNotes(userId)],
  ] as const;

  const settled = await Promise.allSettled(
    taskDefs.map(([, fn]) => start(fn as () => Promise<unknown>))
  );

  const failedSections: string[] = [];
  const ok = new Map<string, unknown>();
  settled.forEach((res, i) => {
    const name = taskDefs[i][0];
    if (res.status === "fulfilled") {
      ok.set(name, res.value);
    } else {
      failedSections.push(name);
      logSectionFailure(name, requestId, res.reason);
    }
  });

  const accounts = (ok.get("accounts") as FinancialContext["accounts"]) ?? [];
  const today =
    (ok.get("today") as FinancialContext["today"]) ?? {
      date: getTodayDateString(),
      income: 0,
      expense: 0,
      net: 0,
      transferCount: 0,
      transactionsCount: 0,
    };
  const month =
    (ok.get("month") as FinancialContext["month"]) ?? {
      month: getTodayDateString().substring(0, 7),
      income: 0,
      salaryIncome: 0,
      otherIncome: 0,
      expense: 0,
      net: 0,
    };
  const debtsList = (ok.get("debts") as FinancialContext["debtsList"]) ?? null;
  const activeBills = ok.get("activeBills") as
    | Awaited<ReturnType<typeof getActiveRecurringBills>>
    | undefined;

  // Derived sections from THIS snapshot (no extra reads).
  let obligations: ObligationsOverview;
  let upcomingBills = [] as FinancialContext["upcomingBills"];
  const obligationsReady = ok.has("accounts") && ok.has("debts") && ok.has("activeBills");
  if (obligationsReady && activeBills) {
    obligations = computeObligationsOverview({
      accounts,
      debts: debtsList as unknown as Array<Record<string, unknown>>,
      bills: activeBills,
    });
    upcomingBills = computeUpcomingBills(activeBills, 30);
  } else {
    if (!ok.has("activeBills")) failedSections.push("upcomingBills");
    failedSections.push("obligations");
    logSectionFailure(
      "obligations",
      requestId,
      new Error("prerequisite sections unavailable (accounts/debts/activeBills)")
    );
    const total = accounts.reduce((s, a) => s + a.balance, 0);
    obligations = {
      totalBalance: total,
      totalObligations: 0,
      available: total,
      billsUpcoming: [],
      debtsPending: [],
    };
  }

  // Pace derives from the snapshot month/obligations (no duplicate reads);
  // its own loader remains the fallback path for other callers.
  let paceInfo = "";
  if (ok.has("month") && obligationsReady) {
    try {
      paceInfo = await deps.getSpendingPaceInfo(userId, { month, obligations });
    } catch (e) {
      failedSections.push("pace");
      logSectionFailure("pace", requestId, e);
    }
  } else {
    failedSections.push("pace");
    logSectionFailure("pace", requestId, new Error("prerequisite sections unavailable (month/obligations)"));
  }

  const budgetAlerts = ok.get("budgetAlerts") as
    | Awaited<ReturnType<typeof getBudgetAlertsText>>
    | undefined;

  const criticalFailure: CriticalSection | null = failedSections.includes("accounts")
    ? "accounts"
    : failedSections.includes("today")
      ? "today"
      : failedSections.includes("month")
        ? "month"
        : null;

  const unavailableSections = [...new Set(failedSections)]
    .map((s) => SECTION_LABELS[s] || s)
    .filter((label) => !failedSections.includes("accounts") || label !== SECTION_LABELS.accounts);

  return {
    accounts,
    today,
    month,
    topExpenses: (ok.get("topExpenses") as FinancialContext["topExpenses"]) ?? [],
    recent: (ok.get("recent") as FinancialContext["recent"]) ?? [],
    obligations,
    budgetAlertsText: budgetAlerts?.text ?? "",
    paceInfo,
    habitsText: (ok.get("habits") as string) ?? "",
    upcomingBills,
    debtsList,
    goalsList: (ok.get("goals") as FinancialContext["goalsList"]) ?? null,
    history: (ok.get("history") as AiMessageRow[]) ?? [],
    memorySummary: (ok.get("memorySummary") as FinancialContext["memorySummary"]) ?? null,
    userMemoryNotes: (ok.get("userMemoryNotes") as string) ?? "",
    failedSections: [...new Set(failedSections)],
    unavailableSections,
    criticalFailure,
  };
}
