;
import { formatEgp, getSavingsGoals } from "../../finance";

import type { AssistantResponse } from "../../types";
import { egpToPiastresForAction } from "../actions";

import { computeNextDueDate } from "../obligations";
import { parseArabicNumber } from "../text";
import type { LocalParserContext } from "./shared";

export async function handlePlanningIntents(ctx: LocalParserContext): Promise<AssistantResponse | null> {
  const { rawQuery, query, cashAcc, hasRecurrenceHint, userId } = ctx;
// 3(e). Savings goals: إنشاء / إيداع / حذف
  const goalCreatePattern =
    /(اعمل|انشئ|انشا|ضيف|ابدأ|نشئ|اسعى)\s*(هدف|ادخار|توفير)|عايز\s*اوفر\s+\d|هدف\s*(توفير|ادخار)\s*\d|استهدف\s+\d|نفسي\s*اوفر\s+\d/i;

  if (goalCreatePattern.test(query)) {
    const amountNum = parseArabicNumber(query);
    if (amountNum && amountNum > 0) {
      let title = "هدف ادخار";
      const titleMatch = rawQuery.match(/(?:لل|لـ|ل)([\u0600-\u06FF]{2,})/i);
      if (titleMatch) title = `ادخار: ${titleMatch[1]}`;
      const forTarget = rawQuery.match(/هدف\s+توفير\s+[\d\.]+\s*([\u0600-\u06FF]{1,})/i);
      if (forTarget) title = `ادخار: ${forTarget[1]}`;
      return {
        text: "هدف جميل! جاهز أعمل الهدف:",
        action: {
          type: "savings_goal_create",
          amount: 0,
          amountEgp: 0,
          description: title,
          category: "ادخار",
          accountId: cashAcc.id,
          accountName: cashAcc.name,
          targetAmount: egpToPiastresForAction(amountNum),
          requiresConfirmation: true,
          confirmationMessage: `هدف ادخار جديد 🎯\n📝 ${title}\n💵 الهدف: ${amountNum} جنيه\n\nتأكيد إنشاء الهدف؟`,
        },
      };
    }
  }

  const isDepositToGoal =
    /(ودعت|حطيت|حولت|ضيف|اديت|بقي)\s*(في|لل|على|ل)?\s*(الهدف|هدف)/i.test(query) ||
    (/(هدف|ادخار)/i.test(query) && /(ودعت|حولت|ضيف|حطيت)/i.test(query));

  if (isDepositToGoal) {
    const amountNum = parseArabicNumber(query);
    const goals = await getSavingsGoals(userId);
    if (goals.length === 0) return { text: "مفيش أهداف ادخار لسه — قولي «اعمل هدف توفير 5000» وهاعملهولك 🎯" };
    let target = (goals as Array<Record<string, unknown>>)[0];
    const kwMatch = rawQuery.match(/هدف\s*([\u0600-\u06FF]{1,})/i);
    if (kwMatch) {
      const found = (goals as Array<Record<string, unknown>>).find((g) =>
        String(g.title).includes(kwMatch[1])
      );
      if (found) target = found;
    }
    if (!amountNum || amountNum <= 0) {
      return { text: `قولي المبلغ اللي هتحوله لهدف «${target.title}» 🎯` };
    }
    return {
      text: "تمام، هودّع للهدف:",
      action: {
        type: "savings_deposit",
        amount: egpToPiastresForAction(amountNum),
        amountEgp: amountNum,
        description: String(target.title),
        category: "ادخار",
        accountId: cashAcc.id,
        accountName: cashAcc.name,
        entityId: Number(target.id),
        requiresConfirmation: true,
        confirmationMessage:
          `إيداع في هدف الادخار 🎯\n📝 ${target.title}\n💵 ${amountNum} جنيه\n(المبلغ من ${cashAcc.name})\n\nتأكيد الإيداع؟`,
      },
    };
  }

  const isGoalDeleteCommand = /(امسح|احذف|اشيل)\s*(الهدف|هدف)/i.test(query);
  if (isGoalDeleteCommand) {
    const goals = await getSavingsGoals(userId);
    if (goals.length === 0) return { text: "مفيش أهداف تحذفها ✅" };
    const target = (goals as Array<Record<string, unknown>>)[0];
    return {
      text: "جاهز أمسح الهدف:",
      action: {
        type: "savings_goal_delete",
        amount: 0,
        amountEgp: 0,
        description: String(target.title),
        category: "ادخار",
        accountId: cashAcc.id,
        accountName: cashAcc.name,
        entityId: Number(target.id),
        requiresConfirmation: true,
        confirmationMessage: `هحذف هدف «${target.title}» 🗑️\n(المبلغ المحفوظ فيه: ${formatEgp(Number(target.current_amount) || 0)})\nمتأكد؟`,
      },
    };
  }

  // 3(f). فواتير دورية
  const billPattern =
    /(ضيف|اضيف|حط|احط|اضف|أضف|سجل|انشئ|اسجل|خطط)\s*(فاتورة|اشتراك|ايجار)|فاتورة\s*(جديدة|دورية|شهرية|سنوية|اسبوعية|دي)|اشتراك\s*شهري|عندي\s*فاتورة|ايجار/i;

  if (billPattern.test(query) || (hasRecurrenceHint && /فاتورة|اشتراك|ايجار/i.test(query))) {
    const amountNum = parseArabicNumber(query);
    if (amountNum && amountNum > 0) {
      let billName = "فاتورة دورية";
      const nameMatch = rawQuery.match(/فاتورة\s+([\u0600-\u06FF]{2,})/i) || rawQuery.match(/([\u0600-\u06FF]{2,})\s*فاتورة/i);
      if (nameMatch) billName = nameMatch[1];
      else if (/ايجار/i.test(query)) billName = "إيجار";
      const freq = /كل\s*يوم|يومي|يوميا/i.test(query) ? ("daily" as const) : /اسبوع/i.test(query) ? ("weekly" as const) : /سنوي|كل\s*سنة/i.test(query) ? ("yearly" as const) : /ربع\s*سنوي/i.test(query) ? ("quarterly" as const) : ("monthly" as const);
      const dayMatch = query.match(/يوم\s*(\d{1,2})/i);
      const dayOfMonth = dayMatch ? Number(dayMatch[1]) : 1;
      const dueDate = computeNextDueDate(dayOfMonth);
      const freqLabel = freq === "daily" ? "يومي" : freq === "weekly" ? "أسبوعي" : freq === "yearly" ? "سنوي" : freq === "quarterly" ? "كل 3 شهور" : "شهري";
      return {
        text: "تمام، هضيف الفاتورة الدورية:",
        action: {
          type: "bill_create",
          amount: egpToPiastresForAction(amountNum),
          amountEgp: amountNum,
          description: billName,
          category: "فواتير والتزامات",
          accountId: cashAcc.id,
          accountName: cashAcc.name,
          frequency: freq,
          dayOfMonth,
          dueDate,
          requiresConfirmation: true,
          confirmationMessage:
            `فاتورة دورية 🧾\n📝 ${billName}\n💵 ${amountNum} جنيه\n🔄 ${freqLabel} (يوم ${dayOfMonth})\n📅 أول استحقاق: ${dueDate}\n\nتأكيد الإضافة؟`,
        },
      };
    }
  }

  // 3(g). حدود الميزانية
  const budgetSetPattern = /(حد\s*مصروف|حد\s*شهري|حد\s*ل|بجيت|ميزانية\s*ل|حدد\s*حد|ضع\s*حد|حط\s*حد)/i;

  if (budgetSetPattern.test(query)) {
    const amountNum = parseArabicNumber(query);
    if (amountNum && amountNum > 0) {
      let cat = "أخرى";
      if (/سجائر|دخان/i.test(query)) cat = "سجائر";
      else if (/اكل|طعام|شرب|مطعم|غدا|عشا|فطار|قهوة|شاي|سوبر/i.test(query)) cat = "طعام ومشروبات";
      else if (/بنزين|مواصلات|تاكسي|اوبر/i.test(query)) cat = "مواصلات وبنزين";
      else if (/فواتير|نت|كهربا|غاز|مياه|ايجار|اشتراكات/i.test(query)) cat = "فواتير والتزامات";
      else if (/دوا|صيدلية|صحة|علاج/i.test(query)) cat = "صحة وعلاج";
      else if (/تسوق|هدوم|ملابس|شراء|مول/i.test(query)) cat = "تسوق ومشتريات";
      return {
        text: "تمام، هحدد الميزانية:",
        action: {
          type: "budget_set",
          amount: egpToPiastresForAction(amountNum),
          amountEgp: amountNum,
          description: cat,
          category: cat,
          accountId: cashAcc.id,
          accountName: cashAcc.name,
          requiresConfirmation: true,
          confirmationMessage: `حد مصاريف شهرية 📊\n📝 التصنيف: ${cat}\n💵 الحد الشهري: ${amountNum} جنيه\n\nتأكيد؟`,
        },
      };
    }
  }
  return null;
}
