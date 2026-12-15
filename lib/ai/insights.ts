
import {
  getAccounts,
  getCategoryBudgets,
  getDailySummary,
  getDebts,
  getMonthlySummary,
  getSavingsGoals,
  getSettings,
  updateSetting,
  formatEgp,
  getTodayDateString,
} from "../finance";
import { getUpcomingBills } from "../bills";
import { requireTenantUserId } from "../user-session";
import type { ParsedAction } from "../types";
import { daysInCurrentMonth, getObligationsOverview } from "./obligations";

export async function getBudgetAlertsText(userId: number): Promise<{ text: string; warnings: Array<{ category: string; spent: number; limit: number; percent: number; exceeded: boolean }> }> {
  userId = requireTenantUserId(userId);
  const budgets = await getCategoryBudgets(undefined, userId);
  const warnings = budgets.filter((b) => b.is_warning || b.is_exceeded).map((b) => ({
    category: b.category,
    spent: b.spent_amount,
    limit: b.monthly_limit,
    percent: b.percentage,
    exceeded: b.is_exceeded,
  }));
  if (warnings.length === 0) {
    return { text: "مفيش تصنيف عدّى أو قرب من حده الشهر ده ✅", warnings };
  }
  const lines = warnings.map((w) =>
    w.exceeded
      ? `⚠️ **${w.category}** خلصت حدك الشهري: صرفت ${formatEgp(w.spent)} من ${formatEgp(w.limit)} (${w.percent}%)`
      : `⚠️ **${w.category}** قربت تعدّي الحد: صرفت ${formatEgp(w.spent)} من ${formatEgp(w.limit)} (${w.percent}%)`
  );
  return { text: lines.join("\n"), warnings };
}

// ------------------------------------------------------------------
// FEATURE: Spending pace forecast ("وتيرة الصرف")
// ------------------------------------------------------------------
export async function getSpendingPaceInfo(
  userId: number,
  prefetched?: {
    month?: Awaited<ReturnType<typeof getMonthlySummary>>;
    obligations?: Awaited<ReturnType<typeof getObligationsOverview>>;
  }
): Promise<string> {
  userId = requireTenantUserId(userId);
  const { day, total } = daysInCurrentMonth();
  const month = prefetched?.month ?? (await getMonthlySummary(undefined, userId));
  const ov = prefetched?.obligations ?? (await getObligationsOverview(userId));
  const avg = day > 0 ? month.expense / day : 0;
  const remaining = total - day;
  const projected = Math.round(month.expense + avg * remaining * 100) / 100;
  const daysFunded = avg > 0 ? Math.floor(ov.available / avg) : remaining;

  let text =
    `وتيرة صرفك الشهر ده 🏃\n` +
    `• صرفت حتى الآن (اليوم ${day} من ${total}): ${formatEgp(month.expense)}\n` +
    `• متوسط صرفك اليومي: ${formatEgp(avg)}\n` +
    `• لو كمّلت بنفس الوتيرة، مصاريفك هتوصل آخر الشهر ≈ ${formatEgp(projected)}\n`;
  if (ov.available > 0) {
    text += `• المتاح بعد الالتزامات (${formatEgp(ov.available)}) هيكفّي تقريباً **${daysFunded} يوم** بالوتيرة دي\n`;
  }
  text += `\n(أرقام تقديرية على أساس المصروفات المسجلة بس)`;
  return text;
}

// ------------------------------------------------------------------
// FEATURE: Daily smart brief (لمحة ذكية)
// ------------------------------------------------------------------
export async function getSmartBrief(userId: number): Promise<string> {
  userId = requireTenantUserId(userId);
  const today = await getDailySummary(undefined, userId);
  const month = await getMonthlySummary(undefined, userId);
  const accounts = await getAccounts(userId);
  const upcoming = await getUpcomingBills(userId, 14);
  const debts = await getDebts(userId);
  const goals = await getSavingsGoals(userId);
  const budgetAlerts = await getBudgetAlertsText(userId);
  const pace = await getSpendingPaceInfo(userId);
  const total = accounts.reduce((s, a) => s + a.balance, 0);

  const lines: string[] = [];
  lines.push(`🧠 **لمحتك المالية الذكية** (${getTodayDateString()})`);
  lines.push(``);
  lines.push(`💵 إجمالي فلوسك: ${formatEgp(total)}`);
  lines.push(
    `   • الكاش: ${formatEgp(accounts.find((a) => a.name.includes("كاش") && !a.name.includes("فودافون"))?.balance || 0)}`
  );
  lines.push(
    `   • البنك: ${formatEgp(accounts.find((a) => a.name.includes("بنك"))?.balance || 0)}`
  );
  lines.push(
    `   • فودافون كاش: ${formatEgp(accounts.find((a) => a.name.includes("فودافون"))?.balance || 0)}`
  );
  lines.push(``);
  lines.push(`📆 النهارده: دخل ${formatEgp(today.income)} / مصروف ${formatEgp(today.expense)}`);
  lines.push(
    `📊 الشهر: دخل ${formatEgp(month.income)} / مصروف ${formatEgp(month.expense)} / الصافي ${month.net >= 0 ? "+" : ""}${formatEgp(month.net)}`
  );
  lines.push(``);
  if (upcoming.length > 0) {
    lines.push(`🔔 فواتير قدامك (خلال 14 يوم):`);
    for (const b of upcoming.slice(0, 5)) {
      lines.push(`   • ${b.name}: ${formatEgp(b.amount)} (فاضل ${b.days_until_due} يوم)`);
    }
  } else {
    lines.push(`🔔 مفيش فواتير مستحقة قريب ✅`);
  }
  const pendingDebts = (debts as Array<Record<string, unknown>>).filter(
    (d) => d.status === "pending" && d.type === "i_owe"
  );
  if (pendingDebts.length > 0) {
    lines.push(`💳 ديون مستحقة عليك: ${pendingDebts.slice(0, 3).map((d) => `${d.title} (${formatEgp(Math.max((Number(d.amount) || 0) - (Number(d.paid_amount) || 0), 0))})`).join("، ")}`);
  }
  lines.push(``);
  lines.push(budgetAlerts.text);
  lines.push(``);
  lines.push(pace);
  if ((goals as Array<Record<string, unknown>>).length > 0) {
    lines.push(``);
    lines.push(`🎯 أهدافك الحالية:`);
    for (const g of (goals as Array<Record<string, unknown>>).slice(0, 3)) {
      const current = Number(g.current_amount) || 0;
      const target = Number(g.target_amount) || 0;
      const pct = target > 0 ? Math.round((current / target) * 100) : 0;
      lines.push(`   • ${g.title}: ${formatEgp(current)} من ${formatEgp(target)} (${pct}%)`);
    }
  }
  lines.push(``);
  lines.push(`أنا معاك في أي حاجة ❤️ — قولي «لمحتك» في أي وقت.`);
  return lines.join("\n");
}

// ------------------------------------------------------------------
// FEATURE: Persistent habits memory (settings key "ai_habits")
// ------------------------------------------------------------------
interface HabitStore {
  categories: Record<string, number>;
  accounts: Record<string, number>;
}

async function readHabitStore(userId: number): Promise<HabitStore> {
  const settings = await getSettings(userId);
  try {
    const parsed = JSON.parse(settings.ai_habits || "{}");
    return {
      categories: parsed.categories || {},
      accounts: parsed.accounts || {},
    };
  } catch {
    return { categories: {}, accounts: {} };
  }
}

export async function updateHabitsWithAction(userId: number, action: ParsedAction): Promise<void> {
  try {
    const store = await readHabitStore(userId);
    let kind = action.category || "أخرى";
    if (action.type === "budget_set") kind = action.description || "أخرى";

    if (kind && kind !== "أخرى") {
      store.categories[kind] = (store.categories[kind] || 0) + 1;
    }
    if (action.accountName && !action.accountName.includes("تحويل")) {
      store.accounts[action.accountName] = (store.accounts[action.accountName] || 0) + 1;
    }

    for (const key of ["categories", "accounts"] as const) {
      const sorted = Object.entries(store[key]).sort((a, b) => b[1] - a[1]);
      if (sorted.length > 8) {
        const trimmed: Record<string, number> = {};
        for (const [k, v] of sorted.slice(0, 8)) trimmed[k] = v;
        store[key] = trimmed;
      }
    }

    await updateSetting("ai_habits", JSON.stringify(store), userId);
  } catch (e) {
    console.error("Failed to update habits:", e instanceof Error ? e.message : e);
  }
}

export async function getHabitsText(userId: number): Promise<string> {
  userId = requireTenantUserId(userId);
  const store = await readHabitStore(userId);
  const cats = Object.entries(store.categories).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const accs = Object.entries(store.accounts).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const parts: string[] = [];
  if (cats.length) parts.push(`أكتر تصنيفاتك تكراراً: ${cats.map(([n, c]) => `${n} (${c} مرة)`).join("، ")}`);
  if (accs.length) parts.push(`حساباتك المفضلة: ${accs.map(([n, c]) => `${n} (${c} مرة)`).join("، ")}`);
  return parts.length ? parts.join(" — ") : "لسه بجمع عاداتك، سجّل عمليات وهافهمك أكتر";
}

// ------------------------------------------------------------------
// ACTION_JSON helpers (shared between chat pipeline & receipt scan)
// ------------------------------------------------------------------
