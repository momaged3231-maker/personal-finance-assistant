
import {
  formatEgp,
  gamEyaFreqAdvLabel,
  gamEyaFreqLabel,
  gamEyaPeriodUnit,
  gamEyaPeriodUnitPlural,
  getAccounts,
  getDailySummary,
  getDebts,
  getExpenseCategoriesBreakdown,
  getMonthlySummary,
  getRecentTransactions,
  getSavingsGoals,
} from "../finance";
import { requireTenantUserId } from "../user-session";
import type { AssistantResponse, ParsedAction } from "../types";
import { egpToPiastresForAction, notificationToAction, splitAssistantRequests } from "./actions";
import { getBudgetAlertsText, getSpendingPaceInfo, getSmartBrief } from "./insights";
import { computeNextDueDate, getObligationsOverview } from "./obligations";
import { normalizeArabic, parseArabicNumber } from "./text";

function extractPersonName(raw: string): string | undefined {
  const prefixed = raw.match(/(?:ل|لم|من|عند|عن|مع)\s*([\u0600-\u06FF]{3,})/i);
  if (prefixed) {
    const name = prefixed[1];
    if (!/^(دين|قرض|جديدة|جديد|البنك|الكاش|فودافون|مصروف|عملية|سجائر|اكل|مدة|لمدة|شهور|اشهر|شهر|الشهر|قسط|كل|عليك|عليا)/i.test(name)) {
      return name;
    }
  }
  const afterDebt = raw.match(/دين\s+([\u0600-\u06FF]{3,})/i);
  if (afterDebt) {
    const name = afterDebt[1];
    if (!/^(من|و|عن|ل)/i.test(name)) return name;
  }
  return undefined;
}

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";

// Extract (person → amount) pairs from a multi-debt command like
// «سجل لي 3 ديون: لمحمد 500 ولأحمد 300» or single «عندي دين 500 لمحمد»
function extractDebtPairs(raw: string): Array<{ person: string; amount: number }> {
  const s = (raw || "").replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
  const segs = s
    .split(/[،,؛;]|:\s*|(?:\s*و(?:ل|لم)\s*)/)
    .map((t) => t.trim())
    .filter(Boolean);
  const pairs: Array<{ person: string; amount: number }> = [];
  for (const seg of segs) {
    const digitsSeg = seg.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
    const m =
      digitsSeg.match(/(?:ل|لم|عند|من|سجل)\s*([\u0600-\u06FF]{3,})\s*(\d+(?:\.\d+)?)/i) ||
      digitsSeg.match(/(\d+(?:\.\d+)?)\s*(?:جنيه|ج\.م|ججم|ج)?\s*(?:ل|لم)\s*([\u0600-\u06FF]{3,})/i) ||
      digitsSeg.match(/^([\u0600-\u06FF]{3,})\s*(\d+(?:\.\d+)?)$/i);
    if (!m) continue;
    const a = m[1];
    const b = m[2];
    const person = /^[\u0600-\u06FF]/.test(a) ? a : b;
    const amount = parseFloat(/^[\u0600-\u06FF]/.test(a) ? b : a);
    if (
      person &&
      !/^(دين|ديون|سجل|اضيف|ضيف|لي|عندي|معايا|قرض|كل|ال|مدة|لمدة|شهور|اشهر|شهر|الشهر|قسط|استحقاق)/i.test(person) &&
      isFinite(amount) &&
      amount > 0
    ) {
      pairs.push({ person, amount });
    }
  }
  return pairs;
}

// ------------------------------------------------------------------
// Gam'eya (جمعية) structure parsing — cyclic savings club
// "جمعية قسطها 1000 شهريا لمدة 10 شهور وقبضي في الشهر الخامس"
// ------------------------------------------------------------------
function gamEyaReceiptDateFromNow(
  receiptPeriod: number,
  installmentDay = 1,
  frequency: "daily" | "weekly" | "monthly" = "monthly"
): string {
  const now = new Date();
  if (frequency === "monthly") {
    const target = new Date(now.getFullYear(), now.getMonth() + (receiptPeriod - 1), 1);
    return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-${String(Math.max(1, Math.min(installmentDay, 28))).padStart(2, "0")}`;
  }
  const target = new Date(now);
  target.setDate(now.getDate() + (frequency === "weekly" ? (receiptPeriod - 1) * 7 : receiptPeriod - 1));
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-${String(Math.max(1, target.getDate())).padStart(2, "0")}`;
}

const AR_ORDINALS: Array<[RegExp, number]> = [
  [/الاول|الأول|اول\b|\bواحد\b/, 1],
  [/التاني|الثاني|ثاني\b|\bاتنين\b/, 2],
  [/التالت|الثالث|ثالث\b|\bتلاته\b|\bتلاتة\b/, 3],
  [/الرابع|\bأربعه\b|\bأربعة\b|\bاربع\b/, 4],
  [/الخامس|\bخمسه\b|\bخمسة\b/, 5],
  [/السادس|\bسته\b|\bستة\b/, 6],
  [/السابع|\bسبع(?:ة|ه)\b/, 7],
  [/التامن|الثامن|\bثمانيه\b|\bثمانية\b/, 8],
  [/التاسع|\bتسعه\b|\bتسعة\b/, 9],
  [/العاشر|\bعشره\b|\bعشرة\b/, 10],
];

/** Tries to extract a strict gam'eya structure (installment + cycle periods, optionally receipt period/day/date). Returns null if not strict. */
function parseGamEyaStructure(
  raw: string
): null | {
  installment: number;
  months: number;
  receiptMonth?: number;
  installmentDay?: number;
  receiptDate?: string;
  frequency?: "daily" | "weekly" | "monthly";
} {
  const q = raw.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));

  let installment: number | undefined;
  const installMatch =
    q.match(/قسط(ها|ي| الشهري| الشهريه|ه)?\s*(?:بـ?|هو|يساوي| بتاعتها)?\s*(\d+(?:\.\d+)?)/i) ||
    q.match(/(\d+(?:\.\d+)?)\s*(?:جنيه|جنية|ج\.م)?\s*(?:شهريا|شهري\b|شهريه|كل\s*شهر|في\s*ال?شهر\b|اسبوع(?:ي|ى|ية)?\b|كل\s*اسبوع|يومي|يومى|كل\s*يوم)/i) ||
    q.match(/(\d+(?:\.\d+)?)\s*(?:جنيه|جنية|ج\.م)\s*.*?(?:ال?قسط|على\s*ال?شهر)/i);
  if (installMatch) installment = Number(installMatch[installMatch.length - 1]);
  if (!installment) {
    const bare = q.match(/(?:جمعية|جامعية|جمعيه)\s*(?:بالمبلغ|بـ?|بقيمة|)\s*(\d+(?:\.\d+)?)/i);
    if (bare) installment = Number(bare[1]);
  }
  if (!installment || !isFinite(installment) || installment <= 0) return null;

  let months: number | undefined;
  const monthsMatch =
    q.match(/(?:على|لمدة|لـ?|مدتها|عدد)\s*(\d{1,3})\s*(?:شهور|اشهر|شهر\b|أسابيع|اسابيع|اسبوع(?:ات)?\b|أيام|ايام|يوم\b|دورات|مرات)/i) ||
    q.match(/(\d{1,3})\s*(?:شهور|اشهر\b|أسابيع|اسابيع|اسبوع(?:ات)?\b|أيام|ايام\b|دورات)/i);
  if (monthsMatch) months = Number(monthsMatch[1]);
  if (!months || !isFinite(months) || months <= 0) return null;

  let frequency: "daily" | "weekly" | "monthly" = "monthly";
  if (/اسبوع|اسبوعي|اسبوعى|اسبوعية|اسبوعياً|كل\s*اسبوع|على\s*ال?اسبوع|بالاسبوع|اسبوعين/i.test(q)) {
    frequency = "weekly";
  } else if (/يومي|يومى|يومية|يومياً|يوميا|كل\s*يوم|على\s*ال?يوم|بالنهار|بالروتين\s*اليومي/i.test(q)) {
    frequency = "daily";
  }

  let receiptMonth: number | undefined;
  const receiptAnchor = q.match(/(قبضي|اقبض|هقبض|بستلم|باخد\s*ال?قبض|القبض|ميعاد\s*ال?قبض|شهر\s*ال?قبض)/i);
  if (receiptAnchor && receiptAnchor.index !== undefined) {
    const tail = q.slice(receiptAnchor.index, receiptAnchor.index + 40);
    for (const [re, n] of AR_ORDINALS) {
      if (re.test(tail)) {
        receiptMonth = n;
        break;
      }
    }
    if (!receiptMonth) {
      const digit = tail.match(/(\d{1,2})/);
      if (digit) receiptMonth = Number(digit[1]);
    }
  }

  let installmentDay: number | undefined;
  const dayMatch = q.match(/(?:يوم|بيوم|كل\s*شهر\s*يوم)\s*(\d{1,2})/i);
  if (dayMatch) installmentDay = Number(dayMatch[1]);

  let receiptDate: string | undefined;
  const dateMatch = q.match(/بتاريخ\s*(\d{1,2})\s*[\/\-\.]\s*(\d{1,2})(?:\s*[\/\-\.]\s*(\d{2,4}))?/i);
  if (dateMatch) {
    const dd = Number(dateMatch[1] || "1");
    const mm = Number(dateMatch[2] || "1");
    let yyyy = dateMatch[3] ? Number(dateMatch[3]) : new Date().getFullYear();
    if (yyyy < 100) yyyy = 2000 + yyyy;
    receiptDate = `${yyyy}-${String(mm).padStart(2, "0")}-${String(Math.min(28, dd)).padStart(2, "0")}`;
  }

  return { installment, months, receiptMonth, installmentDay, receiptDate, frequency };
}

// ------------------------------------------------------------------
// FEATURE: Budget alerts (category limits crossed / near limit)
// ------------------------------------------------------------------

// Local Egyptian Arabic Parser & Financial Query Engine
export async function handleLocalEgyptianQuery(
  userPrompt: string,
  userId: number,
  _depth = 0
): Promise<AssistantResponse> {
  userId = requireTenantUserId(userId);

  // MULTI-REQUEST: handle every request in the message, each with its own
  // action card. Previously only the first was returned and the rest were
  // silently lost (the owner's report).
  if (_depth === 0) {
    const segments = splitAssistantRequests(userPrompt);
    if (segments.length > 1) {
      const results = await Promise.all(
        segments.map((seg) => handleLocalEgyptianQuery(seg, userId, 1))
      );
      const actions = results.flatMap((r) =>
        r.actions || (r.action ? [r.action] : [])
      );
      if (actions.length > 0) {
        return {
          text: results.map((r, i) => `${i + 1}) ${r.text}`).join("\n\n"),
          actions,
        };
      }
      if (results.every((r) => r.unhandledByLocal)) {
        return { text: userPrompt, unhandledByLocal: true };
      }
      return { text: results.map((r) => r.text).filter(Boolean).join("\n\n") };
    }
  }

  const rawQuery = userPrompt.trim();
  const query = normalizeArabic(rawQuery);
  const accounts = await getAccounts(userId);
  const cashAcc = accounts.find((a) => a.name.includes("كاش") && !a.name.includes("فودافون")) || accounts[0];
  const bankAcc = accounts.find((a) => a.name.includes("بنك")) || accounts[1];
  const vfAcc = accounts.find((a) => a.name.includes("فودافون")) || accounts[2];

  const hasRecurrenceHint = /كل\s*شهر|شهري|شهرية|دورية|يوم\s*[0-9٠-٩]{1,2}/i.test(query);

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

  // 0. Bank / InstaPay / Vodafone Cash notification pasting:
  // "قرأت إشعار البنك: تم خصم 200 ج.م من حسابك لدى المتجر..."
  const isBankNotification =
    /انستاباي|instapay|فودافون كاش|vodafone cash|vodafone|عزيزي العميل|تم خصم مبلغ|تم استلام مبلغ|خصم من حساب|حسابك الجاري|دفع فوري|حوالة فورية|عملية شراء|معاملة بنكية|اعتمادات|الأهلي|البنك الأهلي|cip|wallet|دفع إلكتروني|الكتروني/i.test(query);

  if (isBankNotification) {
    const action = notificationToAction(rawQuery, accounts);
    if (action) {
      return {
        text: "وصلني الإشعار، جاهز أسجله كعملية:",
        action,
      };
    }
  }

  // 1. Check for Expense Recording Commands:
  // "سجل 75 جنيه سجائر", "صرفت ٢٠ جنيه لبن رايب", "دفعت ٥٠ بنزين", "اشتريت ب 30 شاي"
  const isExpenseCommand =
    (/^(سجل|صرفت|دفعت|اشتريت|ادفع|خصم)($|\s|[0-9])/i.test(query) ||
      (/(جنيه|ج\.م)/.test(query) && /(سجائر|اكل|شرب|غدا|عشا|فطار|بنزين|مواصلات|تاكسي|اوبر|قهوة|شاي|سوبرماركت|لبن)/i.test(query))) &&
    !/دين|ديون|قرض|سداد|مستحقات|هدف|ادخار|توفير/i.test(query) &&
    !(hasRecurrenceHint && /فاتورة|اشتراك/i.test(query)) &&
    !/جامعية|جمعية|جامعيه|جمعيه/i.test(query);

  const isIncomeCommand =
    (/^(دخلت|جالي|قبضت|كسبت|استلمت|دخل|ايراد)($|\s|[0-9])/i.test(query) ||
      (/(مرتب|شغل|ارباح|دخل)/i.test(query) && /(دخلت|قبضت|جالي)/i.test(query))) &&
    !/جامعية|جمعية|جامعيه|جمعيه/i.test(query);

  const isTransferCommand =
    /^(حولت|حول|نقلت|انقل|ابعت|تحويل)($|\s|[0-9])/i.test(query) &&
    !/هدف|ادخار|توفير|دين|ديون/i.test(query);

  if (isExpenseCommand && !isIncomeCommand && !isTransferCommand) {
    const amountNum = parseArabicNumber(query);
    if (amountNum && amountNum > 0) {
      // Extract description
      let desc = query
        .replace(/^(سجل|صرفت|دفعت|اشتريت|ادفع|خصم)\s*/i, "")
        .replace(/(\d+(\.\d+)?|٠|١|٢|٣|٤|٥|٦|٧|٨|٩)+\s*(جنيه|ج\.م|ج)?\s*/gi, "")
        .replace(/(من\s+الكاش|من\s+البنك|من\s+فودافون|كاش|بنك)/gi, "")
        .trim();

      if (!desc) desc = "مصروف";

      // Detect category
      let category = "أخرى";
      if (/سجائر|سجاير|دخان|شيشة/i.test(query)) category = "سجائر";
      else if (/اكل|طعام|شرب|غدا|عشا|فطار|ساندوتش|قهوة|شاي|كافيه|سوبرماركت|لبن/i.test(query)) category = "طعام ومشروبات";
      else if (/بنزين|مواصلات|تاكسي|اوبر|ميكروباص|مترو/i.test(query)) category = "مواصلات وبنزين";
      else if (/فاتورة|نت|كهربا|غاز|مياه|ايجار/i.test(query)) category = "فواتير والتزامات";
      else if (/دوا|صيدلية|دكتور|علاج/i.test(query)) category = "صحة وعلاج";
      else if (/شراء|تسوق|هدوم|ملابس/i.test(query)) category = "تسوق ومشتريات";

      // Account detection
      let selectedAcc = cashAcc;
      if (/بنك|فيزا|البنك/i.test(query)) selectedAcc = bankAcc;
      else if (/فودافون|محفظة/i.test(query)) selectedAcc = vfAcc;

      const piastres = egpToPiastresForAction(amountNum);
      // Unrecognized item (e.g. "تبس", "شبسي"): the card must ask the user
      // expense-vs-income and let them pick the category before saving.
      const needsTypeConfirmation = category === "أخرى";

      return {
        text: `تمام، جاهز أسجل لك المصروف ده:`,
        action: {
          type: "expense",
          amount: piastres,
          amountEgp: amountNum,
          description: desc,
          category,
          needsTypeConfirmation,
          accountId: selectedAcc.id,
          accountName: selectedAcc.name,
          requiresConfirmation: true,
          confirmationMessage: `هسجل:\n💰 ${amountNum} جنيه\n📝 ${desc} (${category})\n🏦 من حساب: ${selectedAcc.name}\n\nتأكيد الحفظ؟`,
        },
      };
    }
  }

  // 2. Check for Income Recording Commands:
  // "دخلت 600 دخل إضافي", "جالي 12000 مرتب", "قبضت 500 شغل اضافي"
  if (isIncomeCommand) {
    const amountNum = parseArabicNumber(query);
    if (amountNum && amountNum > 0) {
      let category = "دخل إضافي";
      let desc = "دخل إضافي";

      if (/مرتب|راتب/i.test(query)) {
        category = "مرتب";
        desc = "مرتب شهري";
      }

      // Check account
      let selectedAcc = cashAcc;
      if (/بنك|فيزا/i.test(query)) selectedAcc = bankAcc;
      else if (/فودافون/i.test(query)) selectedAcc = vfAcc;

      const piastres = egpToPiastresForAction(amountNum);

      return {
        text: `تمام، هسجل الإيراد الجديد:`,
        action: {
          type: "income",
          amount: piastres,
          amountEgp: amountNum,
          description: desc,
          category,
          accountId: selectedAcc.id,
          accountName: selectedAcc.name,
          requiresConfirmation: true,
          confirmationMessage: `هسجل إيراد:\n💰 ${amountNum} جنيه\n📝 ${desc} (${category})\n📥 لحساب: ${selectedAcc.name}\n\nتأكيد الحفظ؟`,
        },
      };
    }
  }

  // 3. Check for Transfer Commands:
  // "حولت 500 للبنك", "حول 200 من الكاش لفودافون كاش"
  if (isTransferCommand) {
    const amountNum = parseArabicNumber(query);
    if (amountNum && amountNum > 0) {
      let fromAcc = cashAcc;
      let toAcc = bankAcc;

      if (/فودافون/i.test(query) && (/كاش/i.test(query) || /من الكاش/i.test(query))) {
        fromAcc = cashAcc;
        toAcc = vfAcc;
      } else if (/من البنك/i.test(query) && /للكاش|كاش/i.test(query)) {
        fromAcc = bankAcc;
        toAcc = cashAcc;
      } else if (/فودافون/i.test(query)) {
        toAcc = vfAcc;
      }

      const piastres = egpToPiastresForAction(amountNum);

      return {
        text: `تمام، جاهز أنفذ التحويل المالي:`,
        action: {
          type: "transfer",
          amount: piastres,
          amountEgp: amountNum,
          description: `تحويل من ${fromAcc.name} إلى ${toAcc.name}`,
          category: "تحويل",
          accountId: fromAcc.id,
          accountName: fromAcc.name,
          toAccountId: toAcc.id,
          toAccountName: toAcc.name,
          requiresConfirmation: true,
          confirmationMessage: `تحويل مالي:\n💸 ${amountNum} جنيه\nمن: ${fromAcc.name}\nإلى: ${toAcc.name}\n\nتأكيد العملية؟`,
        },
      };
    }
  }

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

  // 3(d). Debts: إنشاء / سداد / حذف
  const isDebtPaymentPattern =
    /(سددت|سدد|بسدد|دفعت|اديت|ودعت|سداد|دفعة|دفعات)/i.test(query) &&
    /(دين|مستحقات|اللي\s*عليا|قرض)/i.test(query) &&
    /[0-9٠-٩]/.test(query);
  const personName = extractPersonName(rawQuery);
  const debtCreatePattern =
    /(ضيف\s*دين|اضيف\s*دين|سجل\s*(?:لي\s+)?(?:كل\s+)?(?:ال)?(?:دين|ديون)|دين\s+جديد|استلفت|سلفت\s*من|اقترضت|اقرَضتُ|عليا\s+دين|بقيت\s+مديون|سلفني|اقرضني|عندي\s*(?:دين|ديون)|لي\s*(?:دين|ديون)|سجلها|سجله|سجلهم|مديون|استدانت|مطلوب\s*مني)/i;
  const debtPairs = extractDebtPairs(rawQuery);

  if (debtCreatePattern.test(query) || ((/دين|ديون|قرض/i.test(query)) && !isDebtPaymentPattern && !/امسح|احذف|اشيل|الغي/i.test(query))) {
    const amountNum = parseArabicNumber(query);
    if (amountNum && amountNum > 0) {
      let debtKind: ParsedAction["debtKind"] = "i_owe";
      if (/جامعية|جمعية|جامعيه|جمعيه/i.test(query)) debtKind = "gam_eya";
      else if (/مديني|عنده\s+عندي|مستحق\s+لي|دين\s+لي|بستلفني|تسدلي|مداين/i.test(query)) debtKind = "owed_to_me";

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
      (d) => d.status === "pending" && d.type === "i_owe"
    );
    if (pending.length === 0) return { text: "مفيش ديون مستحقة عليك عشان تسددها ✅" };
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
          `سداد دين 💳\n` +
          `📝 ${target.title}\n` +
          `💵 ${amountNum} جنيه (هيتبقى ${formatEgp(Math.max(remaining - egpToPiastresForAction(amountNum), 0))})\n` +
          `تأكيد السداد؟`,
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
    /(ضيف|اضيف|حط|احط|اضف|أضف|سجل|انشئ|اسجل|خطط)\s*(فاتورة|اشتراك)|فاتورة\s*(جديدة|دورية|شهرية|سنوية|اسبوعية|دي)|اشتراك\s*شهري|عندي\s*فاتورة/i;

  if (billPattern.test(query) || (hasRecurrenceHint && /فاتورة|اشتراك/i.test(query))) {
    const amountNum = parseArabicNumber(query);
    if (amountNum && amountNum > 0) {
      let billName = "فاتورة دورية";
      const nameMatch = rawQuery.match(/فاتورة\s+([\u0600-\u06FF]{2,})/i) || rawQuery.match(/([\u0600-\u06FF]{2,})\s*فاتورة/i);
      if (nameMatch) billName = nameMatch[1];
      const freq = /اسبوع/i.test(query) ? ("weekly" as const) : /سنوي|كل\s*سنة/i.test(query) ? ("yearly" as const) : /ربع\s*سنوي/i.test(query) ? ("quarterly" as const) : ("monthly" as const);
      const dayMatch = query.match(/يوم\s*(\d{1,2})/i);
      const dayOfMonth = dayMatch ? Number(dayMatch[1]) : 1;
      const dueDate = computeNextDueDate(dayOfMonth);
      const freqLabel = freq === "weekly" ? "أسبوعي" : freq === "yearly" ? "سنوي" : freq === "quarterly" ? "كل 3 شهور" : "شهري";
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

  // 4. Financial Query Answering:
  // "معايا كام؟", "رصيدي كام؟", "إجمالي فلوسي"
  if (/معايا كام|رصيدي كام|اجمالي فلوسي|فلوسي كام|كل الفلوس/i.test(query)) {
    const totalPiastres = accounts.reduce((acc, a) => acc + a.balance, 0);
    const details = accounts.map((a) => `• ${a.name}: ${formatEgp(a.balance)}`).join("\n");
    return {
      text: `إجمالي فلوسك حالياً:\n✨ ${formatEgp(totalPiastres)}\n\nتفاصيل الحسابات:\n${details}`,
    };
  }

  // "رصيدي في البنك كام؟"
  if (/رصيد.*البنك|البنك فيه كام|معايا كام في البنك/i.test(query)) {
    return {
      text: `رصيدك الحالي في البنك:\n🏦 ${formatEgp(bankAcc.balance)}`,
    };
  }

  // "رصيد الكاش كام؟"
  if (/رصيد.*الكاش|الكاش فيه كام|معايا كام كاش/i.test(query)) {
    return {
      text: `الكاش اللي معاك في جيبك حالياً:\n💵 ${formatEgp(cashAcc.balance)}`,
    };
  }

  // "رصيد فودافون كاش؟"
  if (/فودافون|محفظة/i.test(query) && /كام|رصيد/i.test(query)) {
    return {
      text: `رصيد محفظة فودافون كاش:\n📱 ${formatEgp(vfAcc.balance)}`,
    };
  }

  // "صرفت كام النهارده؟"
  if (/صرفت كام النهارده|مصاريف النهارده|صرفت كام اليوم|مصروف النهارده/i.test(query)) {
    const today = await getDailySummary(undefined, userId);
    if (today.expense === 0) {
      return {
        text: `ما صرفتش أي حاجة النهارده خالص! 🎉\nصافي اليوم: +${formatEgp(today.income)}`,
      };
    }
    return {
      text: `مصروفاتك النهارده:\n💸 ${formatEgp(today.expense)}\nودخلك النهارده: ${formatEgp(today.income)}\nصافي اليوم: ${today.net >= 0 ? "+" : ""}${formatEgp(today.net)}`,
    };
  }

  // "دخلت كام النهارده؟"
  if (/دخلت كام النهارده|دخل النهارده|ايراد النهارده|عملت كام النهارده/i.test(query)) {
    const today = await getDailySummary(undefined, userId);
    return {
      text: `إجمالي دخلك النهارده:\n💰 ${formatEgp(today.income)}\n(ومصروفك النهارده: ${formatEgp(today.expense)})`,
    };
  }

  // "أكتر حاجة بصرف عليها إيه؟"
  if (/اكتر حاجة.*بصرف|اكتر مصروف|بصرف فلوسي في ايه/i.test(query)) {
    const breakdown = await getExpenseCategoriesBreakdown(undefined, userId);
    if (breakdown.length === 0) {
      return {
        text: `لسه مفيش مصروفات مسجلة للشهر ده عشان أحللها لك!`,
      };
    }
    const top = breakdown[0];
    const summary = breakdown
      .slice(0, 3)
      .map((b, i) => `${i + 1}. ${b.category}: ${formatEgp(b.total)} (${b.count} عملية)`)
      .join("\n");

    return {
      text: `أكتر حاجة بتصرف عليها الشهر ده هي:\n🔥 **${top.category}** بإجمالي ${formatEgp(top.total)}\n\nأعلى 3 تصنيفات:\n${summary}`,
    };
  }

  // "لمحة ذكية" / "وتيرة الصرف" / "تنبيهات الميزانية"
  if (/لمحة|لمحه|لمحتي|لمحتى|برايف|بروفايل|تقرير\s+شامل|موقفي\s+الكامل|صورة\s+كاملة|صوره\s+كامله/i.test(query)) {
    return { text: await getSmartBrief(userId) };
  }

  if (/تنبيهات|الميزانية\s+كام|الحدود\s+كام|عدى\s+الحد|عديت\s+الحد|تعدي؟ت\s*الحد|فين\s*باقي\s*الحد|باقي\s*من\s*الحد|خلصت\s*الحد|قرب\s*تعدي/i.test(query)) {
    const alerts = await getBudgetAlertsText(userId);
    return { text: `تنبيهات الميزانية الشهرية 🚨\n\n${alerts.text}` };
  }

  if (/وتيرة|معدل\s+الصرف|هخلص\s+الشهر|هكمل\s+الشهر|ادام\s+كام\s+يوم|على\s+وتيرة|تكفيني\s+كام\s+يوم|بكفي|هوصل\s+اخر\s+الشهر|امتى\s+هخلص/i.test(query)) {
    return { text: await getSpendingPaceInfo(userId) };
  }

  // "ملخص الأسبوع" / "ملخص الشهر"
  if (/ملخص|تقرير/i.test(query)) {
    const month = await getMonthlySummary(undefined, userId);
    const today = await getDailySummary(undefined, userId);
    return {
      text: `📊 **ملخصك المالي الحالي:**\n\n• دخل الشهر: ${formatEgp(month.income)}\n  - المرتب: ${formatEgp(month.salaryIncome)}\n  - دخل إضافي: ${formatEgp(month.otherIncome)}\n• مصروفات الشهر: ${formatEgp(month.expense)}\n• الصافي الشهري: ${month.net >= 0 ? "فائض +" : "عجز "}${formatEgp(month.net)}\n\n• مصروف النهارده: ${formatEgp(today.expense)}`,
    };
  }

  // Saving advice / guidance questions (built from real spending data + quick wins)
  if (/إزاي\s+أقلل|ازاي\s+اقلل|إزاي\s+أوفر|ازاي\s+اوفر|قلل\s+المصاريف|خفض|نصيحة|نصيحني|انصحني|اوفر\s+فلوس|أوفّر/i.test(query)) {
    const breakdown = await getExpenseCategoriesBreakdown(undefined, userId);
    const month = await getMonthlySummary(undefined, userId);
    const topLine =
      breakdown.length > 0
        ? breakdown.slice(0, 3).map((b) => `• ${b.category}: ${formatEgp(b.total)} إجمالي الشهر (${b.count} عملية)`).join("\n")
        : "";
    const advice =
      breakdown.length > 0
        ? `أول خطوة: بص على تلات تصنيفات أكبرهم:\n${topLine}\n\nوبدء بأنشئ حد شهري لكل تصنيف من صفحة الإعدادات (Budgets)، وأي مصروف يعدّي 80% هيجي لك تنبيه وهمّمك متأخرش. `
        : `لسه مفيش مصروفات مسجلة الشهر ده، فأي مصروف بتسجله هيساعدني أديك تحليل أحسن. `;
    return {
      text: `فكرة كويسة نخلي مصروفاتك تتنظم! 💡\n\n${advice}${
        month.expense > 0
          ? `\nصافي الشهر عندك: ${month.net >= 0 ? "فائض +" : "عجز "}${formatEgp(month.net)}`
          : ""
      }\n\nجرب كمان تسجل مصاريفك الصغيرة اليومية (القهوة، المواصلات) وكل ما تسجل أشوفلك نقاط توفير أوتوماتيك.`,
    };
  }

  // ------------------------------------------------------------------
  // 5. & 6. "المتاح بعد الالتزامات" + "قبل ما تدفع… اعرض أثر القرار"
  // ------------------------------------------------------------------
  const isAvailableQuery =
    /متاح|اتفضل|فاضل\s+بعد|بعد الالتزامات|من\s+الالتزامات|اقدر اصرف كام|مش محجوز|محتجز/.test(query);

  const isImpactQueryAttempt =
    /لو\s*(صرفت|دفعت|اشتريت|شريت|خدت|دافعت|صرف|خصمت)\w*\s*\d|هيصلي ايه لو|هقدر اصرف لو|هقدر ادفع|اقدر ادفع|اقدر اشتري/.test(query);

  if (isImpactQueryAttempt && !isAvailableQuery) {
    const amountNum = parseArabicNumber(query);
    if (amountNum && amountNum > 0) {
      const ov = await getObligationsOverview(userId);
      const amountPiastres = egpToPiastresForAction(amountNum);
      const availableAfterPurchase = ov.available - amountPiastres;

      let text =
        `أثر القرار حسب البيانات المسجلة:\n\n` +
        `• رصيدك الحالي: ${formatEgp(ov.totalBalance)}\n` +
        `• الالتزامات القادمة: ${formatEgp(ov.totalObligations)}\n` +
        `• المتاح بعدها: ${formatEgp(Math.max(ov.available, 0))}\n` +
        `• وبعد مصروف ${formatEgp(amountPiastres)}: ${formatEgp(Math.max(availableAfterPurchase, 0))}\n\n`;

      if (availableAfterPurchase >= 0) {
        text += `الموضوع ممكن وفقًا للبيانات المسجلة، لكن هيقلل هامش الأمان عندك.`;
      } else {
        text += `الرقم ده بيعدّي اللي متاح ليك — نسجل مصاريفك الأول ونراجع الصورة مع بعض.`;
      }
      text += `\n(لو عندك مصاريف غير مسجلة، الرقم ممكن يختلف.)`;

      return { text };
    }

    // Impact question without a clear amount → ask for it
    const ov = await getObligationsOverview(userId);
    return {
      text: `يا فندم عايز أجاوبك بدقة، قولي المبلغ:\n💵 المتاح الحالي بعد الالتزامات: ${formatEgp(Math.max(ov.available, 0))}\n\nجرب مثلًا: «لو صرفت 1500 النهارده هيحصلي إيه؟»`,
    };
  }

  if (isAvailableQuery) {
    const ov = await getObligationsOverview(userId);
    const detailLines: string[] = [];
    if (ov.billsUpcoming.length > 0) {
      detailLines.push(ov.billsUpcoming.map((b) => `${b.name}: ${formatEgp(b.amount)}`).join("، "));
    }
    if (ov.debtsPending.length > 0) {
      detailLines.push(ov.debtsPending.map((d) => `${d.title}: ${formatEgp(d.amount)}`).join("، "));
    }

    let text = `المتاح لك بعد الالتزامات المسجلة:\n💵 ${formatEgp(Math.max(ov.available, 0))}`;
    if (ov.totalObligations > 0) {
      text += `\n\nالتزامات الشهر ده (${formatEgp(ov.totalObligations)}):\n• ${detailLines.join("\n• ")}`;
    } else {
      text += `\n\nمفيش التزامات مسجلة عندك الشهر ده — كله ليك. 🎉`;
    }
    text += `\n\n(لو صرفت حاجة زيادة مكتتبهاش، الرقم هيختلف.)`;

    return { text };
  }

  // ------------------------------------------------------------------
  // 7. Financial goals and planning questions
  // ------------------------------------------------------------------
  if (/خطط|هدف|عايز\s+أدخر|ادخار|ادخر|حلم|استثمر|مستقبل/i.test(query)) {
    const accounts = await getAccounts(userId);
    const total = accounts.reduce((acc, a) => acc + a.balance, 0);
    return {
      text: `وصلني! 👌\n\nإجمالي فلوسك الحالي: ${formatEgp(total)}\n\nدي خطة عملية بسيطة:\n• حدد هدف بسيط شهري (مثلاً وفر 10% من دخلك)\n• سجّل هدف في صفحة «الأهداف» وعيّن مبلغ واستمارة\n• كل ما تحوّل أو تودّع فلوس للهدف، سجّلها وهو يبقى يتحدث قدامك\n\nاقدر أساعدك كمان تضع ميزانية شهرية للحاجات الأساسية بدل ما تتسلف.`,
    };
  }

  // Default Egyptian friendly assistant reply
  const accountsShort = accounts.slice(0, 3).map((a) => `${a.name}: ${formatEgp(a.balance)}`).join(" | ");
  return {
    text: `فهمتك يا فندم، ومش فاتني أي حاجة من حسابك الحالي:\n📌 ${accountsShort}\n\nتقدر تسألني بأي طريقة على سبيل المثال:\n• «صرفت كام النهارده؟»\n• «معايا كام في البنك؟»\n• «المتاح بعد الالتزامات كام؟»\n• «لو صرفت 1500 هيحصلي إيه؟»\n• «سجل 75 جنيه سجائر»\n• «دخلت 600 دخل إضافي»\n\nولو قصدك حاجة معينة تاني، قوليها بكلماتك وأنا أرد عليك فوراً.`,
    unhandledByLocal: true,
  };
}

// Full AI Pipeline: Tries OpenAI first if configured, with rich functions; otherwise falls back smoothly to local Egyptian parser
