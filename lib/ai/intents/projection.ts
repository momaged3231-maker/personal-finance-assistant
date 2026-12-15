import { formatEgp } from "../../finance";
import type { AssistantResponse } from "../../types";
import { parseArabicNumber } from "../text";
import { classifyIntent } from "./classify";
import type { LocalParserContext } from "./shared";

// BALANCE_PROJECTION — read-only hypothetical math. NO ledger writes, NO
// confirmation card, NO idempotency key: the planner records it as
// "answered", never as an action. Fees are never invented — when unknown
// we state the result is before any fees.
export async function handleBalanceProjectionIntent(
  ctx: LocalParserContext
): Promise<AssistantResponse | null> {
  const { rawQuery, query, accounts, cashAcc, bankAcc, vfAcc } = ctx;

  if (classifyIntent(rawQuery).intent !== "balance_projection") return null;

  const amountNum = parseArabicNumber(query);
  if (!amountNum || amountNum <= 0) {
    return {
      text: "قولي المبلغ اللي عاوز تحسبه (مثلاً: لو سحبت 100 جنيه من فودافون كاش هيفضل معايا كام؟) وأحسبهولك من غير ما أسجل أي حاجة.",
    };
  }

  // Resolver: explicit من/في phrase first, then any mentioned account.
  const mention = (re: RegExp) => re.test(query);
  let source: (typeof accounts)[number] | undefined;
  if (mention(/من\s+(فودافون|المحفظة)/)) source = vfAcc;
  else if (mention(/من\s+(البنك|فيزا)/)) source = bankAcc;
  else if (mention(/من\s+الكاش/)) source = cashAcc;
  else if (mention(/في\s+(فودافون|المحفظة)/)) source = vfAcc;
  else if (mention(/في\s+(البنك|فيزا)/)) source = bankAcc;
  else if (mention(/في\s+الكاش/)) source = cashAcc;
  else if (mention(/فودافون|محفظة/)) source = vfAcc;
  else if (mention(/بنك|فيزا/)) source = bankAcc;
  else if (mention(/كاش/)) source = cashAcc;

  const isInbound = /(قبضت|استلمت|دخلي|دخل\s+لي|جالي|جاتلي|كسبت)/i.test(query);
  const isWithdrawal = /(سحبت|سحب)/i.test(query);
  const amountPiastres = Math.round(amountNum * 100);

  if (!source) {
    const total = accounts.reduce((sum, a) => sum + a.balance, 0);
    const projected = isInbound ? total + amountPiastres : total - amountPiastres;
    return {
      text:
        `إجمالي رصيدك في كل الحسابات: ${formatEgp(total)}.\n` +
        `لو ${isInbound ? "استلمت" : "صرفت"} ${formatEgp(amountPiastres)}، هيبقى معاك ${formatEgp(projected)} قبل أي رسوم (لو وُجدت).\n` +
        `وده حساب افتراضي، مسجلتش أي عملية.`,
    };
  }

  const projected = isInbound
    ? source.balance + amountPiastres
    : source.balance - amountPiastres;
  const feesNote = isWithdrawal ? "قبل رسوم السحب" : "قبل أي رسوم (لو وُجدت)";
  const verbLabel = isWithdrawal ? "سحبت" : isInbound ? "استلمت" : "صرفت";

  return {
    text:
      `رصيدك في ${source.name}: ${formatEgp(source.balance)}.\n` +
      `لو ${verbLabel} ${formatEgp(amountPiastres)}، هيفضل معاك ${formatEgp(projected)} ${feesNote}.\n` +
      `وده حساب افتراضي، مسجلتش أي عملية.`,
  };
}
