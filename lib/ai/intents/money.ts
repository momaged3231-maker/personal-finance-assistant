;

import type { AssistantResponse } from "../../types";
import { egpToPiastresForAction, notificationToAction } from "../actions";

import { parseArabicNumber } from "../text";
import type { LocalParserContext } from "./shared";
import { classifyIntent, resolveTransferAccounts } from "./classify";

export async function handleMoneyIntents(ctx: LocalParserContext): Promise<AssistantResponse | null> {
  const { rawQuery, accounts, cashAcc, bankAcc, vfAcc, hasRecurrenceHint } = ctx;
  // Polite prefixes («لو سمحت سجل…») must not hide the real command verb.
  const query = ctx.query.replace(/^(لو\s+(سمحت|تكرمت)|من\s+فضلك|بعد\s+اذنك)\s+/i, "");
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

  // Classifier layer: debt intents belong to the debts handler (money runs
  // earlier in the chain and must not swallow them as generic expenses).
  const classification = classifyIntent(rawQuery);
  if (
    classification.intent === "debt_create" ||
    classification.intent === "debt_payment" ||
    classification.intent === "debt_payment_incoming" ||
    classification.intent === "balance_projection"
  ) {
    return null; // debts handler / projection handler own these
  }

  // 1. Check for Expense Recording Commands:
  // "سجل 75 جنيه سجائر", "صرفت ٢٠ جنيه لبن رايب", "دفعت ٥٠ بنزين", "اشتريت ب 30 شاي"
  const isExpenseCommand =
    (/^(سجل|صرفت|دفعت|اشتريت|ادفع|خصم|سحبت|سحب)($|\s|[0-9])/i.test(query) ||
      (/(جنيه|ج\.م)/.test(query) && /(سجائر|اكل|شرب|غدا|عشا|فطار|بنزين|مواصلات|تاكسي|اوبر|قهوة|شاي|سوبرماركت|لبن)/i.test(query))) &&
    !/دين|ديون|قرض|سداد|مستحقات|هدف|ادخار|توفير/i.test(query) &&
    !(hasRecurrenceHint && /فاتورة|اشتراك/i.test(query)) &&
    !/جامعية|جمعية|جامعيه|جمعيه/i.test(query);

  const isIncomeCommand =
    (/^(دخلت|دخل\s+لي|دخلي|جالي|جاتلي|قبضت|كسبت|استلمت|دخل|ايراد)($|\s|[0-9])/i.test(query) ||
      (/(مرتب|شغل|ارباح|دخل)/i.test(query) && /(دخلت|قبضت|جالي|دخل\s+لي)/i.test(query))) &&
    !/جامعية|جمعية|جامعيه|جمعيه/i.test(query);

  const isTransferCommand =
    /^(حولت|حول|نقلت|انقل|ابعت|تحويل|حوّش|حوش)($|\s|[0-9])/i.test(query) &&
    !/هدف|ادخار|توفير|دين|ديون/i.test(query);

  if (isExpenseCommand && !isIncomeCommand && !isTransferCommand) {
    const amountNum = parseArabicNumber(query);
    if (amountNum && amountNum > 0) {
      // Extract description
      let desc = query
        .replace(/^(سجل|صرفت|دفعت|اشتريت|ادفع|خصم|سحبت|سحب)\s*/i, "")
        .replace(/\s*وسجلها\s*مصروف\s*$/i, "")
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
      const needsTypeConfirmation = category === "أخرى" || classification.ambiguous;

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
      // Resolver layer: explicit من/إلى wording wins; legacy defaults
      // (from cash, to bank) apply when unspecified (e.g. «حوّل 500»).
      const resolved = resolveTransferAccounts(query, { cash: cashAcc, bank: bankAcc, vf: vfAcc });
      const fromAcc = resolved.from;
      const toAcc = resolved.to;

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
  return null;
}
