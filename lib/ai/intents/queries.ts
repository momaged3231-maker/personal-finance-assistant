;
import { formatEgp, getAccounts, getDailySummary, getExpenseCategoriesBreakdown, getMonthlySummary } from "../../finance";

import type { AssistantResponse } from "../../types";
import { egpToPiastresForAction } from "../actions";
import { getBudgetAlertsText, getSmartBrief, getSpendingPaceInfo } from "../insights";
import { getObligationsOverview } from "../obligations";
import { parseArabicNumber } from "../text";
import type { LocalParserContext } from "./shared";

export async function handleQueryIntents(ctx: LocalParserContext): Promise<AssistantResponse | null> {
  const { query, accounts, cashAcc, bankAcc, vfAcc, userId } = ctx;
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
