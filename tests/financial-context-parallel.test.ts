import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  loadFinancialContext,
  type FinancialContextDeps,
} from "../lib/ai/context";
import { computeObligationsOverview } from "../lib/ai/obligations";
import { computeUpcomingBills } from "../lib/bills";
import { buildSystemPrompt, type SystemPromptInput } from "../lib/ai/prompts";

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

const USER = 7;

function dueInDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const iso = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${iso(d.getMonth() + 1)}-${iso(d.getDate())}`;
}

interface FakeCapture {
  userIds: number[];
  starts: Array<{ label: string; at: number }>;
  pacePrefetched?: unknown;
}

function fakeDeps(capture: FakeCapture, overrides: Record<string, unknown> = {}): FinancialContextDeps {
  const accounts = [
    { id: 1, name: "الكاش", balance: 60_000, opening_balance: 0, user_id: USER, created_at: "" },
    { id: 2, name: "البنك", balance: 40_000, opening_balance: 0, user_id: USER, created_at: "" },
  ];
  const debts = [
    { id: 1, type: "i_owe", status: "pending", title: "دين أحمد", amount: 30_000, paid_amount: 10_000, due_date: null, user_id: USER },
  ];
  const bills = [
    {
      id: 1, name: "إيجار", amount: 10_000, next_due_date: dueInDays(5), user_id: USER,
      account_id: 1, category: "سكن", frequency: "monthly", day_of_month: 20,
      is_active: true, reminder_days: 3, created_at: "",
    },
  ];
  const track = (label: string) => async (uid: number) => {
    capture.userIds.push(uid);
    capture.starts.push({ label, at: performance.now() });
    return undefined as never;
  };
  const base: Record<string, unknown> = {
    getAccounts: async (uid: number) => { await track("accounts")(uid); return accounts; },
    getDailySummary: async (_d: unknown, uid: number) => { await track("today")(uid); return { date: "2026-12-15", income: 5_000, expense: 2_000, net: 3_000, transferCount: 0, transactionsCount: 2 }; },
    getMonthlySummary: async (_d: unknown, uid: number) => { await track("month")(uid); return { month: "2026-12", income: 100_000, salaryIncome: 80_000, otherIncome: 20_000, expense: 30_000, net: 70_000 }; },
    getExpenseCategoriesBreakdown: async (_d: unknown, uid: number) => { await track("topExpenses")(uid); return [{ category: "طعام", total: 1_000, count: 1 }]; },
    getRecentTransactions: async (_limit: unknown, uid: number) => { await track("recent")(uid); return [{ id: 1, type: "expense", amount: 1_000, description: "غداء", date: "2026-12-15", account_id: 1, to_account_id: null, category: "طعام", user_id: uid }]; },
    getDebts: async (uid: number) => { await track("debts")(uid); return debts; },
    getSavingsGoals: async (uid: number) => { await track("goals")(uid); return [{ id: 1, title: "طوارئ", current_amount: 5_000, target_amount: 50_000, user_id: uid }]; },
    getActiveRecurringBills: async (uid: number) => { await track("activeBills")(uid); return bills; },
    getBudgetAlertsText: async (uid: number) => { await track("budgetAlerts")(uid); return { text: "alerts-text", warnings: [] }; },
    getSpendingPaceInfo: async (uid: number, prefetched?: unknown) => {
      await track("pace")(uid);
      capture.pacePrefetched = prefetched;
      return "pace-text";
    },
    getHabitsText: async (uid: number) => { await track("habits")(uid); return "habits-text"; },
    getConversationHistory: async (uid: number) => { await track("history")(uid); return []; },
    getLatestMemorySummary: async (uid: number) => { await track("memorySummary")(uid); return null; },
    getUserMemoryNotes: async (uid: number) => { await track("userMemoryNotes")(uid); return "notes-text"; },
  };
  return { ...base, ...overrides } as unknown as FinancialContextDeps;
}

test("equivalence: same balances/debts/obligations, derived from one snapshot", async () => {
  const capture: FakeCapture = { userIds: [], starts: [] };
  const ctx = await loadFinancialContext(USER, "req-test-1", fakeDeps(capture));

  assert.equal(ctx.accounts.reduce((s, a) => s + a.balance, 0), 100_000, "balances identical");
  assert.equal(ctx.obligations.totalBalance, 100_000);
  assert.equal(ctx.obligations.totalObligations, 30_000, "debts remaining 20k + bill 10k");
  assert.equal(ctx.obligations.available, 70_000);
  assert.equal(ctx.obligations.debtsPending[0]?.amount, 20_000);
  assert.equal(ctx.upcomingBills.length, 1);
  assert.equal(ctx.upcomingBills[0]?.name, "إيجار");
  assert.equal(ctx.paceInfo, "pace-text");
  const pref = capture.pacePrefetched as { month?: { expense: number }; obligations?: { totalObligations: number } };
  assert.equal(pref?.month?.expense, 30_000, "pace reuses snapshot month (no duplicate read)");
  assert.equal(pref?.obligations?.totalObligations, 30_000, "pace reuses snapshot obligations");
  assert.equal(ctx.criticalFailure, null);
  assert.deepEqual(ctx.failedSections, []);
  assert.equal(ctx.debtsList?.length, 1);
  assert.equal(ctx.userMemoryNotes, "notes-text");
});

test("parallelism: all independent reads start together, not sequentially", async () => {
  const capture: FakeCapture = { userIds: [], starts: [] };
  const deps = fakeDeps(capture);
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const wrapped = {} as FinancialContextDeps;
  for (const [key, fn] of Object.entries(deps)) {
    (wrapped as unknown as Record<string, unknown>)[key] = async (...args: unknown[]) => {
      await delay(40);
      return (fn as (...a: unknown[]) => Promise<unknown>)(...args);
    };
  }
  const t0 = performance.now();
  await loadFinancialContext(USER, "req-test-2", wrapped);
  const elapsed = performance.now() - t0;
  // 13 sequential 40ms reads would take >520ms; parallel should be ~40-80ms.
  assert.ok(elapsed < 300, `parallel load took ${Math.round(elapsed)}ms (sequential would be >520ms)`);
  const first = Math.min(...capture.starts.map((s) => s.at));
  const spread = Math.max(...capture.starts.map((s) => s.at)) - first;
  assert.ok(spread < 100, `all reads launched within ${Math.round(spread)}ms window`);
});

test("optional failure isolation: one failed section degrades alone and is logged", async () => {
  const capture: FakeCapture = { userIds: [], starts: [] };
  const deps = fakeDeps(capture, {
    getSavingsGoals: async () => {
      throw new Error("goals table unavailable");
    },
  });
  const logged: string[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => logged.push(args.map(String).join(" "));
  let ctx;
  try {
    ctx = await loadFinancialContext(USER, "req-test-3", deps);
  } finally {
    console.error = orig;
  }
  assert.equal(ctx.criticalFailure, null);
  assert.equal(ctx.goalsList, null);
  assert.ok(ctx.failedSections.includes("goals"));
  assert.ok(ctx.unavailableSections.includes("أهداف الادخار"));
  assert.equal(ctx.accounts.length, 2, "other sections intact");
  assert.ok(logged.some((l) => l.includes("financial_context_section_failed") && l.includes('"section":"goals"')), "failure logged with section");
  assert.ok(logged.some((l) => l.includes("req-test-3")), "failure logged with requestId");
});

test("critical failure: accounts/today failures are marked critical (never quoted as current)", async () => {
  const cap1: FakeCapture = { userIds: [], starts: [] };
  const ctxA = await loadFinancialContext(
    USER,
    "req-test-4",
    fakeDeps(cap1, {
      getAccounts: async () => {
        throw new Error("accounts read failed");
      },
    })
  );
  assert.equal(ctxA.criticalFailure, "accounts");

  const cap2: FakeCapture = { userIds: [], starts: [] };
  const ctxT = await loadFinancialContext(
    USER,
    "req-test-5",
    fakeDeps(cap2, {
      getDailySummary: async () => {
        throw new Error("daily read failed");
      },
    })
  );
  assert.equal(ctxT.criticalFailure, "today");
  assert.equal(ctxT.accounts.length, 2, "accounts still loaded for the explicit cannot-read reply");

  const ai = read("lib/ai.ts");
  assert.ok(ai.includes("loadFinancialContext(userId, requestId)"), "ai.ts uses the parallel loader");
  assert.ok(ai.includes("مش هعرض عليك أي رقم باعتباره الحالي"), "critical path refuses stale/zero balances");
});

test("tenant isolation: every read receives the same userId", async () => {
  const capture: FakeCapture = { userIds: [], starts: [] };
  await loadFinancialContext(USER, "req-test-6", fakeDeps(capture));
  assert.ok(capture.userIds.length >= 13, "all sections read");
  assert.ok(capture.userIds.every((id) => id === USER), "every section scoped to the tenant user");

  const src = read("lib/ai/context.ts");
  assert.ok(src.includes("requireTenantUserId(userId)"), "tenant guard at loader entry");
  const finance = read("lib/finance.ts");
  assert.ok(finance.includes('.eq("user_id", userId)'), "underlying reads remain user-filtered");
});

test("pure derivations: obligations + upcoming bills match legacy logic", () => {
  const ov = computeObligationsOverview({
    accounts: [{ balance: 100_000 }],
    debts: [
      { type: "i_owe", status: "pending", title: "A", amount: 30_000, paid_amount: 10_000, due_date: "2026-12-31" },
      { type: "owed_to_me", status: "pending", title: "B", amount: 9_999, paid_amount: 0, due_date: null },
      { type: "i_owe", status: "paid", title: "C", amount: 5_000, paid_amount: 5_000, due_date: null },
    ],
    bills: [
      { name: "this-month", amount: 10_000, next_due_date: "2026-12-20" },
      { name: "next-month", amount: 10_000, next_due_date: "2027-01-05" },
    ],
    today: "2026-12-15",
  });
  assert.equal(ov.totalObligations, 30_000, "only i_owe pending + this-month bills");
  assert.equal(ov.available, 70_000);
  assert.equal(ov.billsUpcoming.length, 1);

  const upcoming = computeUpcomingBills(
    [
      { id: 1, name: "soon", amount: 100, next_due_date: "2026-12-20", user_id: 1, account_id: 1, category: "x", frequency: "monthly", day_of_month: 20, is_active: true, reminder_days: 3, created_at: "" },
      { id: 2, name: "far", amount: 100, next_due_date: "2027-03-01", user_id: 1, account_id: 1, category: "x", frequency: "monthly", day_of_month: 1, is_active: true, reminder_days: 3, created_at: "" },
    ] as never,
    30,
    new Date(2026, 11, 15)
  );
  assert.equal(upcoming.length, 1, "30-day window excludes far bill");
  assert.equal(upcoming[0]?.days_until_due, 5);
});

test("prompt: unavailable sections are declared, never presented as zero", () => {
  const input: SystemPromptInput = {
    assistantName: "صاحبي",
    today: { date: "2026-12-15", income: 0, expense: 0, net: 0 },
    accounts: [],
    month: { income: 0, salaryIncome: 0, otherIncome: 0, expense: 0 },
    topExpenses: [],
    recent: [],
    obligations: { totalObligations: 0, available: 0, billsUpcoming: [], debtsPending: [] },
    budgetAlertsText: "",
    paceInfo: "",
    habitsText: "",
    upcomingBills: [],
    debtsList: null,
    goalsList: null,
    memorySummary: null,
    userMemoryNotes: "",
    knowledgeHits: [],
    unavailableSections: ["أهداف الادخار"],
    customPersona: "",
    aiTone: "",
  };
  const prompt = buildSystemPrompt(input);
  assert.ok(prompt.includes("غير متاحة في هذا الطلب"), "unavailable declared in prompt");
  assert.ok(prompt.includes("لا تعرضها كصفر"), "model instructed not to fake zero");
});
