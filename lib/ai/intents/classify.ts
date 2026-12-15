// Dialect classifier + account resolver (Phase-3 architecture spec).
// Parser (word regexes) stays in the intent handlers; this module is the
// Classifier/Resolver layer they consult BEFORE guessing:
// - ambiguous verbs (دفعت لشخص) are flagged instead of silently guessed,
// - transfer from/to accounts resolve explicitly from the wording.

export type IntentKind =
  | "expense"
  | "income"
  | "transfer"
  | "savings"
  | "debt_create"
  | "debt_payment"
  | "debt_payment_incoming"
  | "balance_projection"
  | "query"
  | "unknown";

export interface Classification {
  intent: IntentKind;
  ambiguous: boolean;
  reason?: string;
}

const DEBT_WORDS = /دين|ديون|قرض|اللي\s*عليا|مستحقات/i;
const KNOWN_EXPENSE_HINTS =
  /سجائر|سجاير|دخان|شيشة|اكل|طعام|شرب|غدا|عشا|فطار|ساندوتش|قهوة|شاي|كافيه|سوبرماركت|لبن|بنزين|مواصلات|تاكسي|اوبر|ميكروباص|مترو|فاتورة|نت|كهربا|غاز|مياه|ايجار|دوا|صيدلية|دكتور|علاج|تسوق|هدوم|ملابس|شبسي|تبس|شيبسي/i;

export function classifyIntent(segment: string): Classification {
  // Strip vowel marks/shadda so حوّلت/حوّش match their plain verbs.
  let q = segment.trim().replace(/[\u064B-\u0652\u0640]/g, "");

  // Polite prefixes («لو سمحت سجل…») mask the real command verb — strip first.
  q = q.replace(/^(لو\s+(سمحت|تكرمت)|من\s+فضلك|بعد\s+اذنك)\s+/i, "");

  // BALANCE_PROJECTION wins over every transaction verb: a hypothetical
  // ("لو سحبت… هيفضل معايا كام؟") is a question to compute, never a booking.
  const hypothetical =
    /(لو|هيفضل|هيتبقى|هيبقى|هبقى|بعد\s+ما|كام\s+هيتبقى|رصيدي\s+هيبقى)/.test(q);
  const balanceQuestion =
    /(كام|رصيد|معايا|هيتبقى|هيفضل|هيبقى|هبقى)/.test(q);
  if (hypothetical && balanceQuestion) {
    return { intent: "balance_projection", ambiguous: false };
  }

  // Incoming debt payment: someone paying ME back.
  if (/(دفعلي|دفع\s+لي|سددلي|سدد\s+لي)/i.test(q) || /من\s+دينه/i.test(q)) {
    return { intent: "debt_payment_incoming", ambiguous: false };
  }
  // Outgoing debt payment.
  if (/(سددت|بسدد|سدد|دفعت|اديت|ودعت)/i.test(q) && (DEBT_WORDS.test(q) || /اللي\s*عليا/i.test(q))) {
    return { intent: "debt_payment", ambiguous: false };
  }
  // Debt creation (I owe / owed to me) — dialect forms without the word دين.
  if (
    /(عليا\s*(?:دين\s*)?\d|ليا\s+عند\s+[\u0600-\u06FF]+|عندي\s*(?:دين|ديون)|ضيف\s*دين|اضيف\s*دين|سجل\s*(?:لي\s+)?(?:كل\s+)?(?:ال)?(?:دين|ديون)|استلفت|سلفت\s*من|اقترضت|اقرضني|سلفني)/i.test(
      q
    )
  ) {
    return { intent: "debt_create", ambiguous: false };
  }
  // Savings vs transfer for حوّش: goal context wins, bank/cash context = transfer.
  if (/(حوّش|حوش|حوّشت|حوشت)/i.test(q)) {
    if (/هدف|ادخار|تحويش/i.test(q)) return { intent: "savings", ambiguous: false };
    return { intent: "transfer", ambiguous: false };
  }
  // Transfers (explicit).
  if (/^(حولت|حول|نقلت|انقل|ابعت|تحويل)/i.test(q) || /(حوّل|حول)\s+.*(للبنك|للكاش|لفودافون|لبنك)/i.test(q)) {
    return { intent: "transfer", ambiguous: false };
  }
  // Income dialect verbs.
  if (/^(دخلت|دخل\s+لي|دخلي|جالي|جاتلي|قبضت|كسبت|استلمت|دخل|ايراد)/i.test(q)) {
    return { intent: "income", ambiguous: false };
  }
  // Ambiguous payment to a person: دفعت لأحمد 500 — expense? debt? transfer?
  // Per spec: never let one verb decide; flag it and ask via the card.
  if (/^دفعت(?=\s|\d|$)/.test(q) && /(?:لـ|لأ|لإ|ل)\s*[\u0600-\u06FF]{2,}/.test(q) && !DEBT_WORDS.test(q) && !KNOWN_EXPENSE_HINTS.test(q)) {
    return {
      intent: "expense",
      ambiguous: true,
      reason: "دفعت لشخص — مصروف أم سداد دين؟",
    };
  }
  // Queries (balances, summaries).
  if (/(رصيد|كام|وريني|المتاح|لمحة|تقرير|ملخص|موقف|باقي|عليا\s+كام|ليا\s+كام)/i.test(q) && !/\d/.test(q.replace(/^(سجل|صرفت|دفعت|دخلت|جالي|قبضت)\s*/, ""))) {
    return { intent: "query", ambiguous: false };
  }
  // Expense verbs (سحبت = withdrew-and-spent as a booking when NOT hypothetical).
  if (/^(سجل|صرفت|دفعت|اشتريت|ادفع|خصم|سحبت|سحب)/i.test(q)) {
    return { intent: "expense", ambiguous: false };
  }
  return { intent: "unknown", ambiguous: true, reason: "نية غير واضحة" };
}

export interface AccountLike {
  id: number;
  name: string;
}

export interface TransferAccounts<A extends AccountLike = AccountLike> {
  from: A;
  to: A;
  explicitFrom: boolean;
  explicitTo: boolean;
}

function matchAccount(segment: string, pattern: RegExp, accs: { cash: AccountLike; bank: AccountLike; vf: AccountLike }): AccountLike | null {
  const m = segment.match(pattern);
  if (!m) return null;
  const word = m[1] || "";
  if (/فودافون|محفظة|vodafone/i.test(word)) return accs.vf;
  if (/بنك|فيزا/i.test(word)) return accs.bank;
  if (/كاش/i.test(word)) return accs.cash;
  return null;
}

/**
 * Resolve transfer source/destination from explicit wording:
 * «حوّل من الكاش للبنك 1000» → from=cash, to=bank.
 * Defaults (legacy behavior): from=cash, to=bank; «حوّل 500» alone keeps
 * the cash default so the card can still be confirmed as-is.
 */
export function resolveTransferAccounts<A extends AccountLike>(
  segment: string,
  accs: { cash: A; bank: A; vf: A }
): TransferAccounts<A> {
  const from = matchAccount(segment, /من\s+(الكاش|البنك|بنك|فودافون(?:\s+كاش)?|المحفظة|فيزا)/i, accs);
  const to = matchAccount(segment, /(?:^|\s)(?:إلى|الى|لل|لـ|ل)\s*(الكاش|البنك|بنك|فودافون(?:\s+كاش)?|المحفظة|فيزا)/i, accs);
  const fromAcc = (from as A | null) || accs.cash;
  let toAcc = (to as A | null) || accs.bank;
  const explicitFrom = Boolean(from);
  const explicitTo = Boolean(to);
  if (explicitFrom && explicitTo && fromAcc.id === toAcc.id) {
    // Degenerate wording (من الكاش للكاش): fall back to the other default.
    toAcc = fromAcc.id === accs.bank.id ? accs.cash : accs.bank;
  }
  return { from: fromAcc, to: toAcc, explicitFrom, explicitTo };
}
