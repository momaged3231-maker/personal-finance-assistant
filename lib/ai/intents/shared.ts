import type { Account } from "../../types";

/** Shared context built once per local-parser invocation. */
export interface LocalParserContext {
  rawQuery: string;
  query: string;
  accounts: Account[];
  cashAcc: Account;
  bankAcc: Account;
  vfAcc: Account;
  hasRecurrenceHint: boolean;
  userId: number;
}

export function extractPersonName(raw: string): string | undefined {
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
export function extractDebtPairs(raw: string): Array<{ person: string; amount: number }> {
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
export function gamEyaReceiptDateFromNow(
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
export function parseGamEyaStructure(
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
