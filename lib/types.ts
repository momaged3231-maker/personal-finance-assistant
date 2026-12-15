export interface Account {
  id: number;
  user_id?: number;
  name: string;
  opening_balance: number; // in piastres
  balance: number; // calculated in piastres
  created_at: string;
}

export interface Transaction {
  id: number;
  user_id?: number;
  type: "income" | "expense" | "transfer";
  amount: number; // in piastres
  description: string;
  category: string;
  account_id: number;
  account_name?: string;
  to_account_id?: number | null;
  to_account_name?: string | null;
  date: string; // YYYY-MM-DD
  created_at: string;
}

export interface DailySummary {
  date: string;
  income: number; // piastres
  expense: number; // piastres
  net: number; // piastres
  transferCount: number;
  transactionsCount: number;
}

export interface MonthlySummary {
  month: string;
  income: number;
  expense: number;
  net: number;
  salaryIncome: number;
  otherIncome: number;
}

export type ParsedActionType =
  | "expense"
  | "income"
  | "transfer"
  | "debt_create"
  | "debt_payment"
  | "debt_delete"
  | "savings_goal_create"
  | "savings_deposit"
  | "savings_goal_delete"
  | "bill_create"
  | "budget_set"
  | "transaction_delete"
  | "transaction_update"
  | "gam_eya_create";

/** Editable category suggestions shown in assistant confirmation cards. */
export const EXPENSE_CATEGORIES = [
  "سجائر", "طعام ومشروبات", "مواصلات وبنزين", "فواتير والتزامات",
  "تسوق ومشتريات", "صحة وعلاج", "أخرى",
] as const;
export const INCOME_CATEGORIES = ["مرتب", "دخل إضافي", "أخرى"] as const;

export interface ParsedAction {
  type: ParsedActionType;
  amount: number; // in piastres (where meaningful)
  amountEgp: number;
  description: string;
  category: string;
  accountId: number;
  accountName: string;
  toAccountId?: number;
  toAccountName?: string;
  // Entity management fields
  entityId?: number; // debt / goal / bill id (for payments, deletions, updates)
  transactionId?: number; // for transaction_delete / transaction_update
  personName?: string; // debt counter-party
  dueDate?: string; // YYYY-MM-DD
  debtKind?: "gam_eya" | "i_owe" | "owed_to_me";
  frequency?: "daily" | "weekly" | "monthly" | "quarterly" | "yearly";
  dayOfMonth?: number;
  monthlyInstallment?: number; // piastres — gam'eya installment per month
  totalMonths?: number; // gam'eya cycle length in months
  receiptMonth?: number; // 1-based month index within the cycle when the user collects the pot
  installmentsPaid?: number; // gam'eya installments already paid
  targetAmount?: number; // piastres (savings goal target)
  newAmount?: number; // piastres (transaction_update new amount)
  newCategory?: string; // transaction_update new category
  /** Ambiguous wording (e.g. "تبس/شبسي") — the UI asks expense vs income
   *  and lets the customer edit type + category before saving. */
  needsTypeConfirmation?: boolean;
  /** Client-generated per-card key: confirming twice (retry/reconnect)
   *  executes exactly once on the server. Scoped per user server-side and
   *  fingerprinted against the payload (same key + different data = 409). */
  idempotencyKey?: string;
  /** Set by the client only after the user explicitly picks type+category
   *  on an ambiguous card. The server refuses to ledger anything without it. */
  typeConfirmedByUser?: boolean;
  requiresConfirmation: boolean;
  confirmationMessage: string;
}

export interface UserRecord {
  id: number;
  name: string;
  email: string;
  password?: string;
  phone?: string;
  plan: "free" | "monthly" | "semi-annual" | "annual" | "lifetime";
  status: "active" | "expired" | "pending" | "suspended";
  is_admin?: boolean | number;
  /** Bumped to invalidate all outstanding session cookies (see lib/session.ts). */
  session_version?: number;
  /** Platform (Super Admin) role, orthogonal to tenant subscription plan. */
  platform_role?: "super_admin" | "support_admin" | "billing_admin" | "readonly_admin" | null;
  expires_at?: string;
  device_id?: string;
  is_blocked: number;
  created_at: string;
}

export interface BlockedDeviceRecord {
  id: number;
  device_id: string;
  ip_address?: string;
  reason?: string;
  blocked_at: string;
}

export interface LiveVisitorRecord {
  session_id: string;
  ip_address?: string;
  device_info?: string;
  page?: string;
  last_active_at: string;
}

export interface DebtItem {
  id: number;
  user_id?: number;
  type: "gam_eya" | "i_owe" | "owed_to_me";
  title: string;
  person_name?: string;
  amount: number; // in piastres
  paid_amount: number; // in piastres
  due_date?: string;
  status: "pending" | "paid";
  created_at: string;
}

/** Structured metadata for a gam'eya (جمعية) — stored in settings as JSON under `gam_eya_meta:<debtId>`. */
export interface GamEyaMeta {
  monthlyInstallment: number; // piastres per period
  totalMonths: number; // cycle length (number of collection periods)
  receiptMonth: number; // 1-based period index the user collects the pot (0 = not scheduled)
  installmentDay: number; // day-of-month (monthly) or weekday 1-7 (weekly) for payments (0 = not set)
  startDate?: string; // YYYY-MM-DD of the first installment
  frequency?: "daily" | "weekly" | "monthly"; // collection cadence (defaults to "monthly")
}

export interface GamEyaInstallment {
  label: string; // e.g. "القسط 3"
  monthIndex: number; // 1-based
  dueDate: string | null; // YYYY-MM-DD or null
  amount: number; // piastres
  paid: boolean;
}

export interface SavingsGoalItem {
  id: number;
  user_id?: number;
  title: string;
  target_amount: number; // in piastres
  current_amount: number; // in piastres
  target_date?: string;
  icon?: string;
  created_at: string;
}

export interface CategoryBudgetItem {
  category: string;
  user_id?: number;
  monthly_limit: number; // in piastres
  spent_amount: number; // in piastres
  percentage: number;
  is_warning: boolean;
  is_exceeded: boolean;
}

export interface SmartParsedNotification {
  type: "income" | "expense" | "transfer";
  amount: number; // in piastres
  amountEgp: number;
  description: string;
  category: string;
  accountName: string;
  sourceText: string;
}

export interface AssistantResponse {
  text: string;
  action?: ParsedAction;
  /** Several independent requests in one message — each has its own action
   *  and is confirmed/saved separately (no silent loss of earlier requests). */
  actions?: ParsedAction[];
  /** Per-request outcome from the planner (segment, status, text). */
  requestResults?: Array<{
    segment: string;
    status: "action" | "answered" | "unhandled" | "failed";
    text: string;
  }>;
  data?: Record<string, unknown>;
  /** True when the local parser didn't recognize the intent (should try the LLM) */
  unhandledByLocal?: boolean;
}

// Convert EGP to Piastres (safe integer)
export function egpToPiastres(egp: number | string): number {
  const num = typeof egp === "string" ? parseFloat(egp) : egp;
  if (isNaN(num)) return 0;
  return Math.round(num * 100);
}

// Convert Piastres to EGP
export function piastresToEgp(piastres: number): number {
  return (piastres || 0) / 100;
}

// Format EGP display
export function formatEgp(piastres: number, withSymbol = true): string {
  const egp = piastresToEgp(piastres);
  const formatted = new Intl.NumberFormat("ar-EG", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(egp);
  return withSymbol ? `${formatted} ج.م` : formatted;
}

// NOTE: commission/nisab formulas removed by owner directive (2026-12-14).
// No gross/deduction/net/user-cut calculation exists in the product anymore.

/** Format a Date as local YYYY-MM-DD (never UTC-shifted by toISOString). */
export function formatLocalDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Get today's local date in YYYY-MM-DD
export function getTodayDateString(): string {
  return formatLocalDateString(new Date());
}

/**
 * Human-readable "recorded at" stamp for a transaction's created_at.
 * `date` is the day the money event happened (chosen by the user);
 * `created_at` is when the row was actually saved. Showing both lets the
 * customer distinguish "I spent on Monday" from "I logged it on Tuesday".
 */
export function formatRecordedAt(createdAt?: string | null): string {
  if (!createdAt) return "—";
  const d = new Date(createdAt);
  if (isNaN(d.getTime())) return "—";
  const day = d.toLocaleDateString("ar-EG", { day: "numeric", month: "short", timeZone: "Africa/Cairo" });
  const time = d.toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Cairo" });
  return `${day} · ${time}`;
}

/** Add (or subtract) days to a YYYY-MM-DD string using local calendar math. */
export function addDaysToDateString(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() + days);
  return formatLocalDateString(date);
}
