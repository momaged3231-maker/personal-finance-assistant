;
import { formatEgp, getRecentTransactions } from "../../finance";

import type { AssistantResponse } from "../../types";

import type { LocalParserContext } from "./shared";

export async function handleManageIntents(ctx: LocalParserContext): Promise<AssistantResponse | null> {
  const { rawQuery, query, userId } = ctx;
// 3(b). "امسح آخر مصروف" / "ارجع آخر عملية" / "امسح عملية بنزين"
  const isDeleteCommand =
    /(امسح|احذف|حذف|اشيل|الغي|ارجع|رجع|رجّع|انسي)/i.test(query) &&
    /(آخر|اخر|عملية|مصروف|دخل|معاملة|العمليات)/i.test(query);

  if (isDeleteCommand) {
    const recent = await getRecentTransactions(20, userId);
    if (recent.length === 0) {
      return { text: "مفيش عمليات مسجلة أقدر أمسحها خالص ✅" };
    }
    let target = recent[0];
    const ctx = rawQuery.replace(/امسح|احذف|حذف|اشيل|الغي|ارجع|رجع|رجّع|انسي|آخر|اخر|العمليات|عملية|مصروف|معاملة|دخل/g, "");
    const kw = ctx.trim().replace(/[\.،:؛]/g, "");
    if (kw.length >= 2) {
      const found = recent.find(
        (t) => t.description.includes(kw) || t.category.includes(kw) || t.description.includes(kw.replace(/شهر|يوم|النهارده/g, ""))
      );
      if (found) target = found;
    }
    return {
      text: "جاهز أمسح العملية دي:",
      action: {
        type: "transaction_delete",
        amount: 0,
        amountEgp: 0,
        description: `${target.description} (${target.category})`,
        category: target.category,
        accountId: target.account_id,
        accountName: target.account_name || "",
        transactionId: target.id,
        requiresConfirmation: true,
        confirmationMessage: `هحذف العملية 🗑️\n📝 ${target.description} (${target.category})\n💰 ${formatEgp(target.amount)}\n📅 ${target.date}\n\nمتأكد من الحذف؟`,
      },
    };
  }

  // 3(c). "مش بنزين ده سوبر" → تصحيح آخر عملية
  const correctionMatch = rawQuery.match(/مش\s+(\S+)\s+(?:ده|دي)\s+(.+)/i);
  if (correctionMatch) {
    const recent = await getRecentTransactions(10, userId);
    if (recent.length === 0) {
      return { text: "مفيش عمليات أقدر أعدلها ✅" };
    }
    const target = recent[0];
    const newDesc = correctionMatch[2].trim();
    let newCategory = "أخرى";
    if (/سجائر|دخان|شيشة/i.test(newDesc)) newCategory = "سجائر";
    else if (/اكل|طعام|شرب|غدا|عشا|فطار|قهوة|شاي|سوبرماركت|سوبر|لبن|مطعم|كافيه/i.test(newDesc)) newCategory = "طعام ومشروبات";
    else if (/بنزين|مواصلات|تاكسي|اوبر|مترو|ميكروباص/i.test(newDesc)) newCategory = "مواصلات وبنزين";
    else if (/فاتورة|نت|كهربا|غاز|مياه|ايجار/i.test(newDesc)) newCategory = "فواتير والتزامات";
    else if (/دوا|صيدلية|دكتور|علاج|مستشفى/i.test(newDesc)) newCategory = "صحة وعلاج";
    else if (/هدوم|ملابس|تسوق|شراء|مول/i.test(newDesc)) newCategory = "تسوق ومشتريات";

    return {
      text: "تمام، هعدّل العملية دي:",
      action: {
        type: "transaction_update",
        amount: 0,
        amountEgp: 0,
        description: newDesc,
        category: newCategory,
        accountId: target.account_id,
        accountName: target.account_name || "",
        transactionId: target.id,
        requiresConfirmation: true,
        confirmationMessage:
          `تصحيح آخر عملية ✏️\n` +
          `القديم: ${target.description} (${target.category}) — ${formatEgp(target.amount)}\n` +
          `الجديد: ${newDesc} (${newCategory})\n\n` +
          `(المبلغ والأصل هيفضلوا زي ما هما)\nتأكيد التعديل؟`,
      },
    };
  }
  return null;
}
