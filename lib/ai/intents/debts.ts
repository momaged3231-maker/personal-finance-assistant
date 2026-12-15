;
import { formatEgp, getDebts } from "../../finance";

import type { AssistantResponse, ParsedAction } from "../../types";
import { egpToPiastresForAction } from "../actions";

import { parseArabicNumber } from "../text";
import type { LocalParserContext } from "./shared";
import { extractDebtPairs, extractPersonName } from "./shared";

export async function handleDebtIntents(ctx: LocalParserContext): Promise<AssistantResponse | null> {
  const { rawQuery, query, cashAcc, userId } = ctx;
// 3(d). Debts: إنشاء / سداد / حذف
  const isIncomingDebtPayment = /(دفعلي|دفع\s+لي|سددلي|سدد\s+لي)/i.test(query) || /من\s+دينه/i.test(query);
  const isDebtPaymentPattern =
    /(سددت|سدد|بسدد|دفعت|دفعلي|دفع\s+لي|سددلي|اديت|ودعت|سداد|دفعة|دفعات)/i.test(query) &&
    /(دين|مستحقات|اللي\s*عليا|قرض|دينه)/i.test(query) &&
    /[0-9٠-٩]/.test(query);
  const personName = extractPersonName(rawQuery);
  const debtCreatePattern =
    /(ضيف\s*دين|اضيف\s*دين|سجل\s*(?:لي\s+)?(?:كل\s+)?(?:ال)?(?:دين|ديون)|دين\s+جديد|استلفت|سلفت\s*من|اقترضت|اقرَضتُ|عليا\s+دين|عليا\s*\d|عليّ\s*\d|ليا\s+عند\s+[\u0600-\u06FF]+|بقيت\s+مديون|سلفني|اقرضني|عندي\s*(?:دين|ديون)|لي\s*(?:دين|ديون)|سجلها|سجله|سجلهم|مديون|استدانت|مطلوب\s*مني)/i;
  const debtPairs = extractDebtPairs(rawQuery);

  if (debtCreatePattern.test(query) || ((/دين|ديون|قرض/i.test(query)) && !isDebtPaymentPattern && !/امسح|احذف|اشيل|الغي/i.test(query))) {
    const amountNum = parseArabicNumber(query);
    if (amountNum && amountNum > 0) {
      let debtKind: ParsedAction["debtKind"] = "i_owe";
      if (/جامعية|جمعية|جامعيه|جمعيه/i.test(query)) debtKind = "gam_eya";
      else if (/مديني|عنده\s+عندي|مستحق\s+لي|دين\s+لي|ليا\s+عند|بستلفني|تسدلي|مداين/i.test(query)) debtKind = "owed_to_me";

      let dueDate: string | undefined;
      const dueMatch = query.match(/بعد\s+(\d{1,3})\s*يوم/i);
      if (dueMatch) {
        const d = new Date();
        d.setDate(d.getDate() + Number(dueMatch[1]));
        dueDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      }
      const kindLabel = debtKind === "gam_eya" ? "جامعية (جمعية)" : debtKind === "owed_to_me" ? "دين مستحق لك" : "دين عليك";
      // Every person in "سجل 3 ديون: لمحمد 500 ولأحمد 300" gets their OWN
      // action card — no more "write the next one" and silent data loss.
      const entries = debtPairs.length > 1
        ? debtPairs
        : [{ person: personName, amount: amountNum }];
      const actions = entries
        .filter((e) => e && e.amount > 0)
        .map((e) => {
          const desc = `دين${e.person ? `: ${e.person}` : ""}`;
          return {
            type: "debt_create" as const,
            amount: egpToPiastresForAction(e.amount),
            amountEgp: e.amount,
            description: desc,
            category: "ديون وقروض",
            accountId: cashAcc.id,
            accountName: cashAcc.name,
            personName: e.person,
            debtKind,
            dueDate,
            requiresConfirmation: true,
            confirmationMessage:
              `${kindLabel} 💳\n` +
              `💵 ${e.amount} جنيه\n` +
              `📝 ${desc}\n` +
              `${dueDate ? `📅 مستحق: ${dueDate}\n` : ""}` +
              `تأكيد الحفظ؟`,
          };
        });
      if (actions.length === 0) {
        return { text: "مفيش مبالغ واضحة في الديون اللي كتبتها — اكتبها زي «لمحمد 500 ولأحمد 300»." };
      }
      return {
        text: actions.length > 1
          ? `وصلني، عندك ${actions.length} ديون — جاهز أسجلهم، أكّد كل واحد في بطاقته:`
          : "وصلني، جاهز أسجل الدين:",
        actions,
      };
    } else {
      return {
        text: `تمام، هسجّل الدين ده ليك 📝\nقولي بس التفاصيل بالشكل ده مثلاً:\n• «عندي دين 500 لمحمد»\n• «سجل دين 700 لأحمد استلفته منه»\nوأنا هثبته لك فوراً.`,
      };
    }
  }

  if (isDebtPaymentPattern) {
    const amountNum = parseArabicNumber(query);
    const debts = await getDebts(userId);
    const pending = (debts as Array<Record<string, unknown>>).filter(
      (d) => d.status === "pending" && d.type === (isIncomingDebtPayment ? "owed_to_me" : "i_owe")
    );
    if (pending.length === 0) {
      return {
        text: isIncomingDebtPayment
          ? "مفيش ديون مستحقة ليك عشان تتسدد ✅"
          : "مفيش ديون مستحقة عليك عشان تسددها ✅",
      };
    }
    let target = pending[0];
    if (personName) {
      const found = pending.find(
        (d) =>
          String(d.person_name || "").includes(personName) ||
          String(d.title).includes(personName)
      );
      if (found) target = found;
    }
    const remaining = Math.max((Number(target.amount) || 0) - (Number(target.paid_amount) || 0), 0);
    if (!amountNum || amountNum <= 0) {
      return {
        text: `تمام، الدين ده باقي منه ${formatEgp(remaining)} — قولي المبلغ اللي هتدفعه.`,
      };
    }
    return {
      text: "تمام، هسجل الدفعة دي:",
      action: {
        type: "debt_payment",
        amount: egpToPiastresForAction(amountNum),
        amountEgp: amountNum,
        description: String(target.title),
        category: "ديون وقروض",
        accountId: cashAcc.id,
        accountName: cashAcc.name,
        personName,
        entityId: Number(target.id),
        requiresConfirmation: true,
        confirmationMessage:
          `${isIncomingDebtPayment ? "استلام دفعة دين 💳" : "سداد دين 💳"}\n` +
          `📝 ${target.title}\n` +
          `💵 ${amountNum} جنيه (هيتبقى ${formatEgp(Math.max(remaining - egpToPiastresForAction(amountNum), 0))})\n` +
          `تأكيد العملية؟`,
      },
    };
  }

  const isDebtDeleteCommand = /(امسح|احذف|اشيل|الغي)\s*(الدين|دين)/i.test(query);
  if (isDebtDeleteCommand) {
    const debts = await getDebts(userId);
    const pending = (debts as Array<Record<string, unknown>>).filter(
      (d) => d.type === "i_owe" || d.type === "owed_to_me"
    );
    if (pending.length === 0) return { text: "مفيش ديون تحذفها ✅" };
    let target = pending[0];
    if (personName) {
      const found = pending.find(
        (d) =>
          String(d.person_name || "").includes(personName) ||
          String(d.title).includes(personName)
      );
      if (found) target = found;
    }
    return {
      text: "جاهز أمسح الدين:",
      action: {
        type: "debt_delete",
        amount: 0,
        amountEgp: 0,
        description: String(target.title),
        category: "ديون وقروض",
        accountId: cashAcc.id,
        accountName: cashAcc.name,
        personName,
        entityId: Number(target.id),
        requiresConfirmation: true,
        confirmationMessage: `هحذف الدين 🗑️\n📝 ${target.title} (${formatEgp(Math.max((Number(target.amount) || 0) - (Number(target.paid_amount) || 0), 0))})\n\nمتأكد؟`,
      },
    };
  }
  return null;
}
