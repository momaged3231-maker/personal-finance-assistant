
import { getAccounts, getDebts, getTodayDateString } from "../finance";
import { getActiveRecurringBills } from "../bills";
import { requireTenantUserId } from "../user-session";

export interface ObligationsOverview {
  totalBalance: number; // piastres
  totalObligations: number; // piastres
  available: number; // piastres
  billsUpcoming: Array<{ name: string; amount: number; due: string }>;
  debtsPending: Array<{ title: string; amount: number; due?: string | null }>;
}

function firstOfMonth(dateStr: string): string {
  return dateStr.substring(0, 7) + "-01";
}

function firstOfNextMonth(dateStr: string): string {
  const [y, m] = dateStr.split("-").slice(0, 2).map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

// Pure computation over already-fetched rows (PR-37): lets the parallel
// context loader derive obligations from the SAME accounts/debts/bills
// snapshot it shows in the prompt — no duplicate reads, no divergence.
export function computeObligationsOverview(input: {
  accounts: Array<{ balance: number }>;
  debts: Array<Record<string, unknown>>;
  bills: Array<{ name: string; amount: number; next_due_date: string }>;
  today?: string;
}): ObligationsOverview {
  const { accounts, debts, bills } = input;
  const totalBalance = accounts.reduce((sum, a) => sum + a.balance, 0);

  const today = input.today || getTodayDateString();
  const monthStart = firstOfMonth(today);
  const nextMonthStart = firstOfNextMonth(today);

  const billsUpcoming = bills
    .filter((b) => b.next_due_date >= monthStart && b.next_due_date < nextMonthStart)
    .map((b) => ({ name: b.name, amount: b.amount, due: b.next_due_date }));
  const debtsPending = (debts as Array<Record<string, unknown>>)
    .filter((d) => d.type === "i_owe" && d.status === "pending")
    .map((d) => {
      const amount = Number(d.amount) || 0;
      const paid = Number(d.paid_amount) || 0;
      return {
        title: String(d.title || "دين مستحق"),
        amount: Math.max(amount - paid, 0),
        due: (d.due_date as string | null) || null,
      };
    });

  const billsTotal = billsUpcoming.reduce((s, b) => s + b.amount, 0);
  const debtsTotal = debtsPending.reduce((s, d) => s + d.amount, 0);
  const totalObligations = billsTotal + debtsTotal;

  return {
    totalBalance,
    totalObligations,
    available: totalBalance - totalObligations,
    billsUpcoming,
    debtsPending,
  };
}

// Sum of known financial commitments (recurring bills due this month + unpaid debts you owe)
export async function getObligationsOverview(userId: number): Promise<ObligationsOverview> {
  userId = requireTenantUserId(userId);
  const [accounts, bills, debts] = await Promise.all([
    getAccounts(userId),
    getActiveRecurringBills(userId),
    getDebts(userId),
  ]);
  return computeObligationsOverview({
    accounts,
    debts: debts as Array<Record<string, unknown>>,
    bills,
  });
}

// ------------------------------------------------------------------
// Day / month helpers
// ------------------------------------------------------------------
export function daysInCurrentMonth(): { day: number; total: number } {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  return { day: now.getDate(), total: new Date(year, month + 1, 0).getDate() };
}

// Next practical due date for a bill with day_of_month (handles months already passed)
export function computeNextDueDate(dayOfMonth: number, base = new Date()): string {
  const safeDay = Math.min(Math.max(dayOfMonth || 1, 1), 28);
  const candidate = new Date(base.getFullYear(), base.getMonth(), safeDay);
  if (candidate < new Date(base.getFullYear(), base.getMonth(), base.getDate())) {
    candidate.setMonth(candidate.getMonth() + 1);
  }
  const y = candidate.getFullYear();
  const m = String(candidate.getMonth() + 1).padStart(2, "0");
  const d = String(candidate.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// Extract a person's name from an Arabic command like «ضيف دين 300 لمحمد» / «من دين محمد»
