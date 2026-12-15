;
import { gamEyaFreqAdvLabel, gamEyaFreqLabel, gamEyaPeriodUnit, gamEyaPeriodUnitPlural } from "../../finance";

import type { AssistantResponse } from "../../types";
import { egpToPiastresForAction } from "../actions";

import type { LocalParserContext } from "./shared";
import { extractPersonName, gamEyaReceiptDateFromNow, parseGamEyaStructure } from "./shared";

export async function handleGamEyaIntent(ctx: LocalParserContext): Promise<AssistantResponse | null> {
  const { rawQuery, query, cashAcc } = ctx;
// 0a. Structured gam'eya (جمعية): قسط شهري + عدد شهور + موعد القبض
  // "دخلت جمعية قسطها 1000 شهريا لمدة 10 شهور وقبضي في الشهر الخامس"
  const gamEyaQuery = /جامعية|جمعية|جامعيه|جمعيه/i.test(query);
  const gamStructure = gamEyaQuery ? parseGamEyaStructure(rawQuery) : null;
  if (gamEyaQuery && gamStructure) {
    const gamPersonName =
      extractPersonName(rawQuery) ||
      (rawQuery.match(/جمعية(?:\s+ال)?ه\s+([\u0600-\u06FF]{3,})/i) || [])[1] ||
      (rawQuery.match(/امين(?:ها|ه)?\s+([\u0600-\u06FF]{3,})/i) || [])[1];
    const effectiveName = gamPersonName;
    const pot = gamStructure.installment * gamStructure.months;
    const gamFreq = gamStructure.frequency || "monthly";
    const dueDate =
      gamStructure.receiptDate ||
      (gamStructure.receiptMonth
        ? gamEyaReceiptDateFromNow(gamStructure.receiptMonth, gamStructure.installmentDay || 1, gamFreq)
        : undefined);
    const lines = [
      `جمعية (نظام القبض ${gamEyaFreqLabel(gamFreq)}) 💳`,
      `قسط ${gamEyaFreqAdvLabel(gamFreq)}: ${gamStructure.installment} جنيه × ${gamStructure.months} ${gamEyaPeriodUnitPlural(gamFreq)}`,
      `إجمالي القبض: ${pot} جنيه`,
    ];
    if (gamStructure.receiptMonth) {
      lines.push(`📅 دور القبض (${gamEyaPeriodUnit(gamFreq)}): ${gamStructure.receiptMonth}${dueDate ? ` — بتاريخ ${dueDate}` : ""}`);
    }
    if (gamStructure.installmentDay) {
      lines.push(
        `📆 ميعاد السداد ${
          gamFreq === "weekly" ? "أسبوعياً" : gamFreq === "daily" ? "يومياً" : "كل شهر"
        }${gamFreq === "daily" ? "" : `: يوم ${gamStructure.installmentDay}`}`
      );
    }
    lines.push(`📝 ${effectiveName ? `جمعية: ${effectiveName}` : "جمعية جديدة"}`);
    lines.push(`تأكيد الحفظ؟`);
    return {
      text: "وصلني، جاهز أسجل الجمعية بالتفاصيل دي:",
      action: {
        type: "gam_eya_create",
        amount: egpToPiastresForAction(pot),
        amountEgp: pot,
        description: `جمعية${effectiveName ? `: ${effectiveName}` : ""}`,
        category: "ديون وقروض",
        accountId: cashAcc.id,
        accountName: cashAcc.name,
        personName: effectiveName,
        monthlyInstallment: egpToPiastresForAction(gamStructure.installment),
        totalMonths: gamStructure.months,
        receiptMonth: gamStructure.receiptMonth,
        dayOfMonth: gamStructure.installmentDay,
        dueDate,
        frequency: gamFreq,
        requiresConfirmation: true,
        confirmationMessage: lines.join("\n"),
      },
    };
  }
  return null;
}
