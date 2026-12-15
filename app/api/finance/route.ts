import { NextRequest, NextResponse } from "next/server";
import { requireActiveUser } from "@/lib/auth";
import { isRateLimited } from "@/lib/rate-limit";
import { isPlatformAiConfigKey, isSecretAiSettingKey, stripAiSettings } from "@/lib/platform";
import { resolvePlatformRole } from "@/lib/subscription";
import {
  getAccounts,
  getDailySummary,
  getMonthlySummary,
  getRecentTransactions,
  getTransactionsByDate,
  getExpenseCategoriesBreakdown,
  getCategories,
  createExpense,
  createIncome,
  createTransfer,
  deleteTransaction,
  updateTransaction,
  createAccount,
  updateAccount,
  deleteAccount,
  createCategory,
  deleteCategory,
  getFullBackup,
  resetTransactions,
  getSettings,
  updateSetting,
  parseBankNotification,
  getDebts,
  createDebt,
  updateDebtPayment,
  updateDebt,
  createGamEya,
  updateGamEya,
  getAllGamEyaMeta,
  computeGamEyaInstallments,
  normalizeGamEyaFrequency,
  deleteDebt,
  getSavingsGoals,
  createSavingsGoal,
  depositToSavingsGoal,
  deleteSavingsGoal,
  getCategoryBudgets,
  setCategoryBudget,
  generateWhatsAppSummaryText,
} from "@/lib/finance";
import { assertPiastres, egpToPiastresStrict, resolvePiastres } from "@/lib/money";
import { getObligationsOverview } from "@/lib/ai";
import { addDaysToDateString, getTodayDateString } from "@/lib/types";

/**
 * Canonical amount contract (see lib/money.ts):
 * - `*Egp` fields are EGP; `*Piastres` fields are exact integer piastres.
 * - Legacy `amount`-style fields are EGP (what every UI modal sends).
 * - `paidAmount` is the ONE documented exception: it has always carried
 *   total-paid piastres from the debts page. New callers must use
 *   `paidAmountEgp`; legacy `paidAmount` stays piastres for compatibility.
 * No value-based unit guessing: 1500 EGP is always 150,000 piastres.
 */
const AMOUNT_FIELDS = {
  egpField: "amountEgp",
  piastresField: "amountPiastres",
  legacyField: "amount",
} as const;

function openingBalancePiastres(body: Record<string, unknown>): number {
  if (body.openingBalanceEgp == null && body.openingBalance == null) return 0;
  return resolvePiastres(body, {
    egpField: "openingBalanceEgp",
    legacyField: "openingBalance",
    allowZero: true,
    allowNegative: true,
  });
}

function paidAmountPiastres(body: Record<string, unknown>): number {
  if (body.paidAmountEgp != null) {
    const piastres = egpToPiastresStrict(body.paidAmountEgp);
    if (piastres < 0) throw new RangeError("المبلغ لا يمكن أن يكون سالباً");
    return piastres;
  }
  if (body.paidAmount != null) {
    // Legacy: total paid in piastres (see contract note above).
    return assertPiastres(body.paidAmount, { allowZero: true, field: "paidAmount" });
  }
  throw new RangeError("مبلغ السداد مطلوب");
}

export async function GET(req: NextRequest) {
  try {
    let userId: number;
    let actorUser: Awaited<ReturnType<typeof requireActiveUser>>["user"];
    try {
      const ctx = await requireActiveUser();
      userId = ctx.userId;
      actorUser = ctx.user;
    } catch (e) {
      if (e instanceof Response) return e;
      throw e;
    }

    const { searchParams } = new URL(req.url);
    const view = searchParams.get("view");
    const date = searchParams.get("date");
    const month = searchParams.get("month");

    if (view === "backup") {
      const backup = await getFullBackup(userId);
      return NextResponse.json(backup);
    }

    if (view === "debts") {
      const debts = await getDebts(userId);
      const gamEyaMeta = await getAllGamEyaMeta(userId);
      const gamEyaSchedules: Record<number, unknown> = {};
      for (const [debtId, meta] of Object.entries(gamEyaMeta)) {
        const nId = Number(debtId);
        const debt = (debts as Array<Record<string, unknown>>).find(
          (d) => Number(d.id) === nId
        ) as { paid_amount?: number } | undefined;
        gamEyaSchedules[nId] = computeGamEyaInstallments(
          { paid_amount: Number(debt?.paid_amount || 0) },
          meta
        );
      }
      return NextResponse.json({ debts, gamEyaMeta, gamEyaSchedules });
    }

    if (view === "goals") {
      const goals = await getSavingsGoals(userId);
      return NextResponse.json({ goals });
    }

    if (view === "budgets") {
      const budgets = await getCategoryBudgets(month || undefined, userId);
      return NextResponse.json({ budgets });
    }

    if (view === "whatsapp") {
      const text = await generateWhatsAppSummaryText(date || undefined, userId);
      return NextResponse.json({ text });
    }

    if (view === "day" && date) {
      const summary = await getDailySummary(date, userId);
      const transactions = await getTransactionsByDate(date, userId);
      const accounts = await getAccounts(userId);
      return NextResponse.json({ summary, transactions, accounts });
    }

    if (view === "analytics") {
      const todaySummary = await getDailySummary(undefined, userId);
      const monthSummary = await getMonthlySummary(month || undefined, userId);
      const categoryBreakdown = await getExpenseCategoriesBreakdown(month || undefined, userId);
      const budgets = await getCategoryBudgets(month || undefined, userId);
      return NextResponse.json({
        today: todaySummary,
        month: monthSummary,
        categories: categoryBreakdown,
        budgets,
      });
    }

    // Default: Dashboard data for active user (+ v2 hero/budget/sparkline fields)
    const accounts = await getAccounts(userId);
    const todaySummary = await getDailySummary(undefined, userId);
    const recentTransactions = await getRecentTransactions(15, userId);
    const categories = await getCategories(undefined, userId);
    const settings = stripAiSettings(await getSettings(userId), {
      superAdmin: resolvePlatformRole(actorUser) === "super_admin",
    });
    const totalBalance = accounts.reduce((acc, a) => acc + a.balance, 0);
    const [obligations, budgets, categoryBreakdown, dailySparkline] = await Promise.all([
      getObligationsOverview(userId),
      getCategoryBudgets(undefined, userId),
      getExpenseCategoriesBreakdown(undefined, userId),
      Promise.all(
        Array.from({ length: 14 }, async (_, i) => {
          const date = addDaysToDateString(getTodayDateString(), i - 13);
          const s = await getDailySummary(date, userId);
          return { date, expense: s.expense, net: s.net };
        })
      ),
    ]);

    return NextResponse.json({
      accounts,
      todaySummary,
      recentTransactions,
      categories,
      settings,
      totalBalance,
      available: obligations.available,
      totalObligations: obligations.totalObligations,
      budgets,
      dailySparkline,
      topCategories: categoryBreakdown
        .filter((c) => c.total > 0)
        .sort((x, y) => y.total - x.total)
        .slice(0, 3),
    });
  } catch (error: unknown) {
    console.error("API GET Error:", error);
    const message = error instanceof Error ? error.message : "Internal Server Error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    let userId: number;
    let actorUser: Awaited<ReturnType<typeof requireActiveUser>>["user"];
    try {
      const ctx = await requireActiveUser();
      userId = ctx.userId;
      actorUser = ctx.user;
    } catch (e) {
      if (e instanceof Response) return e;
      throw e;
    }

    if (isRateLimited(`finance-write:${userId}`, 120, 60_000)) {
      return NextResponse.json({ error: "عدد عمليات كبير — انتظر دقيقة وحاول تاني" }, { status: 429 });
    }

    const body = await req.json();
    const { action } = body;

    if (action === "create_expense") {
      const { description, category, accountId, date } = body;
      const piastres = resolvePiastres(body, AMOUNT_FIELDS);
      const transaction = await createExpense({
        amount: piastres,
        description: description || "مصروف",
        category,
        accountId: Number(accountId),
        date,
        userId,
      });
      return NextResponse.json({ success: true, transaction });
    }

    if (action === "create_income") {
      // Commission/nisab system removed by owner directive (2026-12-14):
      // the entered amount is the recorded amount, full stop. No formula,
      // no deduction, no automatic derivation from any other field.
      const { description, category, accountId, date } = body;
      const piastres = resolvePiastres(body, AMOUNT_FIELDS);
      const transaction = await createIncome({
        amount: piastres,
        description: description || "دخل",
        category: category || "دخل إضافي",
        accountId: Number(accountId),
        date,
        userId,
      });
      return NextResponse.json({ success: true, transaction });
    }

    if (action === "create_transfer") {
      const { description, fromAccountId, toAccountId, date } = body;
      const piastres = resolvePiastres(body, AMOUNT_FIELDS);
      const transaction = await createTransfer({
        amount: piastres,
        description: description || "تحويل مالي",
        fromAccountId: Number(fromAccountId),
        toAccountId: Number(toAccountId),
        date,
        userId,
      });
      return NextResponse.json({ success: true, transaction });
    }

    if (action === "delete_transaction") {
      const { id } = body;
      const success = await deleteTransaction(Number(id), userId);
      return NextResponse.json({ success });
    }

    if (action === "update_transaction") {
      const { id, description, category, accountId, toAccountId, date } = body;
      const piastres = resolvePiastres(body, AMOUNT_FIELDS);
      const transaction = await updateTransaction(Number(id), {
        amount: piastres,
        description: description || "عملية مالية",
        category,
        accountId: Number(accountId),
        toAccountId: toAccountId ? Number(toAccountId) : null,
        date,
        userId,
      });
      return NextResponse.json({ success: true, transaction });
    }

    if (action === "update_setting") {
      const { key, value } = body;
      // Platform AI configuration belongs to the super admin only (owner
      // directive): secret provider keys can NEVER be written through this
      // generic endpoint (audited system-settings RPC instead), and other
      // AI/persona keys only by the super admin (legacy-row fallback path).
      if (isPlatformAiConfigKey(String(key))) {
        const isSuper = resolvePlatformRole(actorUser) === "super_admin";
        if (isSecretAiSettingKey(String(key)) || !isSuper) {
          return NextResponse.json(
            { error: "إعدادات الذكاء الاصطناعي والمزودين تُدار من لوحة المنصة (السوبر أدمن) فقط" },
            { status: 403 }
          );
        }
      }
      await updateSetting(key, String(value), userId);
      return NextResponse.json({ success: true });
    }

    if (action === "create_account") {
      const { name } = body;
      const piastres = openingBalancePiastres(body);
      const acc = await createAccount({ name, openingBalance: piastres, userId });
      return NextResponse.json({ success: true, account: acc });
    }

    if (action === "update_account") {
      const { id, name } = body;
      const piastres = openingBalancePiastres(body);
      await updateAccount(Number(id), { name, openingBalance: piastres, userId });
      return NextResponse.json({ success: true });
    }

    if (action === "delete_account") {
      const { id } = body;
      await deleteAccount(Number(id), userId);
      return NextResponse.json({ success: true });
    }

    if (action === "create_category") {
      const { name, type, icon } = body;
      const cat = await createCategory({ name, type, icon, userId });
      return NextResponse.json({ success: true, category: cat });
    }

    if (action === "delete_category") {
      const { id } = body;
      await deleteCategory(Number(id), userId);
      return NextResponse.json({ success: true });
    }

    if (action === "reset_data") {
      await resetTransactions(userId);
      return NextResponse.json({ success: true });
    }

    if (action === "parse_notification") {
      const { text } = body;
      const parsed = parseBankNotification(text || "");
      return NextResponse.json({ success: true, parsed });
    }

    if (action === "create_debt") {
      const { type, title, personName, dueDate } = body;
      const piastres = resolvePiastres(body, AMOUNT_FIELDS);
      const id = await createDebt({
        type,
        title,
        personName,
        amount: piastres,
        dueDate,
        userId,
      });
      return NextResponse.json({ success: true, id });
    }

    if (action === "update_debt_payment") {
      const { id, status } = body;
      const piastres = paidAmountPiastres(body);
      await updateDebtPayment(Number(id), piastres, status, userId);
      return NextResponse.json({ success: true });
    }

    if (action === "update_debt") {
      const { id, type, title, personName, dueDate } = body;
      const piastres =
        body.amountEgp != null || body.amountPiastres != null || body.amount != null
          ? resolvePiastres(body, AMOUNT_FIELDS)
          : undefined;
      await updateDebt(
        Number(id),
        {
          type,
          title,
          personName: personName === undefined ? undefined : (personName || null),
          amount: piastres,
          dueDate: dueDate === undefined ? undefined : (dueDate || null),
        },
        userId
      );
      return NextResponse.json({ success: true });
    }

    if (action === "delete_debt") {
      const { id } = body;
      await deleteDebt(Number(id), userId);
      return NextResponse.json({ success: true });
    }

    if (action === "create_gam_eya") {
      const { title, personName, totalMonths, receiptMonth, installmentDay, dueDate, installmentsPaid, frequency } = body;
      const id = await createGamEya({
        title,
        personName,
        monthlyInstallment: resolvePiastres(body, {
          egpField: "monthlyInstallmentEgp",
          legacyField: "monthlyInstallment",
        }),
        totalMonths: Number(totalMonths),
        receiptMonth: receiptMonth ? Number(receiptMonth) : undefined,
        installmentDay: installmentDay ? Number(installmentDay) : undefined,
        dueDate,
        installmentsPaid: installmentsPaid ? Number(installmentsPaid) : undefined,
        frequency: normalizeGamEyaFrequency(frequency),
        userId,
      });
      return NextResponse.json({ success: true, id });
    }

    if (action === "update_gam_eya") {
      const { id, title, personName, totalMonths, receiptMonth, installmentDay, dueDate, installmentsPaid, frequency } = body;
      await updateGamEya(
        Number(id),
        {
          title,
          personName: personName === undefined ? undefined : (personName || null),
          monthlyInstallment:
            body.monthlyInstallmentEgp != null || body.monthlyInstallment != null
              ? resolvePiastres(body, {
                  egpField: "monthlyInstallmentEgp",
                  legacyField: "monthlyInstallment",
                })
              : undefined,
          totalMonths: totalMonths !== undefined && totalMonths !== null ? Number(totalMonths) : undefined,
          receiptMonth: receiptMonth !== undefined && receiptMonth !== null ? Number(receiptMonth) : undefined,
          installmentDay: installmentDay !== undefined && installmentDay !== null ? Number(installmentDay) : undefined,
          dueDate: dueDate === undefined ? undefined : (dueDate || null),
          installmentsPaid: installmentsPaid !== undefined && installmentsPaid !== null ? Number(installmentsPaid) : undefined,
          frequency: frequency === undefined || frequency === null ? undefined : normalizeGamEyaFrequency(frequency),
        },
        userId
      );
      return NextResponse.json({ success: true });
    }

    if (action === "create_goal") {
      const { title, targetDate, icon } = body;
      const targetPiastres = resolvePiastres(body, {
        egpField: "targetAmountEgp",
        legacyField: "targetAmount",
      });
      const currentPiastres =
        body.currentAmountEgp != null || body.currentAmount != null
          ? resolvePiastres(body, {
              egpField: "currentAmountEgp",
              legacyField: "currentAmount",
              allowZero: true,
            })
          : 0;
      const id = await createSavingsGoal({
        title,
        targetAmount: targetPiastres,
        currentAmount: currentPiastres,
        targetDate,
        icon,
        userId,
      });
      return NextResponse.json({ success: true, id });
    }

    if (action === "deposit_goal") {
      const { id } = body;
      const piastres = resolvePiastres(body, AMOUNT_FIELDS);
      await depositToSavingsGoal(Number(id), piastres, userId);
      return NextResponse.json({ success: true });
    }

    if (action === "delete_goal") {
      const { id } = body;
      await deleteSavingsGoal(Number(id), userId);
      return NextResponse.json({ success: true });
    }

    if (action === "set_budget") {
      const { category } = body;
      const piastres = resolvePiastres(body, {
        egpField: "monthlyLimitEgp",
        legacyField: "monthlyLimit",
      });
      await setCategoryBudget(category, piastres, userId);
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (error: unknown) {
    console.error("API POST Error:", error);
    const message = error instanceof Error ? error.message : "Error performing operation";
    // Validation failures (bad amounts etc.) are client errors, not 500s.
    if (error instanceof RangeError) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}