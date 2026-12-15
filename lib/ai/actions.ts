
import { egpToPiastresStrict } from "../money";
import { parseBankNotification } from "../finance";
import type { Account, AssistantResponse, ParsedAction, ParsedActionType } from "../types";

function toEgpNum(v: unknown): number {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return isFinite(n) ? n : 0;
}

/**
 * Write-path EGP -> piastres for assistant actions: STRICT (rejects >2dp
 * instead of rounding the user's money). Display/prompt conversions keep
 * using piastresToEgp on already-stored integer piastres.
 */
export function egpToPiastresForAction(egp: number): number {
  return egpToPiastresStrict(egp);
}

function buildActionFromRaw(raw: Record<string, unknown>, accounts: Account[]): ParsedAction {
  const type = (String(raw.type || "") || "expense") as ParsedActionType;
  const amountEgp = toEgpNum(raw.amountEgp ?? raw.amount);
  const amount = egpToPiastresForAction(amountEgp);
  const description = String(raw.description || "").trim() || "عملية";
  let category = String(raw.category || "").trim();
  if (/سوبر|هايبر|ماركت|كارفور|متجر|تسوق|هدوم|ملابس|مشتريات/i.test(category) && !/طعام/.test(category)) {
    category = /هدوم|ملابس|تسوق|مشتريات/i.test(category) ? "تسوق ومشتريات" : "طعام ومشروبات";
  }
  if (!category) category = "أخرى";
  const accountNameRaw = String(raw.accountName || "").trim();

  const cashAcc = accounts.find((a) => a.name.includes("كاش") && !a.name.includes("فودافون"));
  const targetAcc =
    accounts.find((a) => accountNameRaw && a.name.includes(accountNameRaw)) ||
    cashAcc ||
    accounts[0] ||
    null;

  let toAcc: Account | undefined;
  if (type === "transfer") {
    toAcc = accounts.find((a) => targetAcc && a.id !== targetAcc.id) || accounts[1];
  }

  const freq = String(raw.frequency || "");
  const validFreq: Array<"weekly" | "monthly" | "quarterly" | "yearly"> = ["weekly", "monthly", "quarterly", "yearly"];
  const dayOfMonthRaw = Number(raw.dayOfMonth);

  return {
    type,
    amount,
    amountEgp,
    description,
    category,
    accountId: targetAcc?.id || 1,
    accountName: targetAcc?.name || "الكاش",
    toAccountId: toAcc?.id,
    toAccountName: toAcc?.name,
    personName: raw.personName ? String(raw.personName) : undefined,
    dueDate: raw.dueDate ? String(raw.dueDate) : undefined,
    debtKind: (["gam_eya", "i_owe", "owed_to_me"].includes(String(raw.debtKind)) ? (String(raw.debtKind) as ParsedAction["debtKind"]) : undefined),
    frequency: validFreq.includes(freq as never) ? (freq as ParsedAction["frequency"]) : undefined,
    dayOfMonth: isFinite(dayOfMonthRaw) && dayOfMonthRaw > 0 ? dayOfMonthRaw : undefined,
    targetAmount: raw.targetAmountEgp !== undefined ? egpToPiastresForAction(toEgpNum(raw.targetAmountEgp)) : undefined,
    newAmount: type === "transaction_update" ? amount : undefined,
    newCategory: type === "transaction_update" ? category : undefined,
    transactionId: raw.transactionId ? Number(raw.transactionId) : undefined,
    requiresConfirmation: true,
    confirmationMessage: "",
  };
}

// Extract ACTION_JSON from a model reply and build the ParsedAction (if any)
export function parseActionReply(reply: string, accounts: Account[], fallbackText = ""): AssistantResponse {
  if (!reply.includes("ACTION_JSON:")) return { text: reply };
  const parts = reply.split("ACTION_JSON:");
  const messageText = parts[0].trim() || fallbackText;
  try {
    const raw = JSON.parse(parts[1].trim());
    if (raw && raw.error) {
      return { text: (messageText && messageText !== fallbackText ? messageText + "\n" : "") + String(raw.error) };
    }
    const action = buildActionFromRaw(raw || {}, accounts);
    action.confirmationMessage = messageText;
    return { text: messageText, action };
  } catch (e) {
    if (e instanceof RangeError) {
      // Strict-money rejection (e.g. model returned 10.005 EGP): never round
      // silently and never surface the raw ACTION_JSON to the user.
      return {
        text: "المبلغ المستخرج غير صالح — لازم يكون بمنزلتين عشريتين على الأكثر. تماماً كما هو مكتوب، بلا تقريب. سجّل العملية يدوياً أو ابعت مبلغاً أدق.",
      };
    }
    console.error("Failed to parse action json", e);
    return { text: reply };
  }
}

// ------------------------------------------------------------------
// FEATURE: Receipt / notification scanning (vision)
// ------------------------------------------------------------------

export function notificationToAction(text: string, accounts: Account[]): ParsedAction | null {
  const parsed = parseBankNotification(text);
  if (!parsed || parsed.amountEgp <= 0) return null;

  let acc = accounts.find((a) => a.name.includes(parsed.accountName));
  if (!acc) {
    acc =
      parsed.accountName.includes("فودافون") || /فودافون|vodafone/i.test(parsed.sourceText)
        ? accounts.find((a) => a.name.includes("فودافون")) || accounts[0]
        : accounts.find((a) => a.name.includes("بنك")) || accounts[0];
  }
  if (!acc) return null;

  const type: ParsedActionType = parsed.type === "income" ? "income" : parsed.type === "transfer" ? "transfer" : "expense";
  return {
    type,
    amount: parsed.amount,
    amountEgp: parsed.amountEgp,
    description: parsed.description,
    category: parsed.category,
    accountId: acc.id,
    accountName: acc.name,
    requiresConfirmation: true,
    confirmationMessage:
      `قريت الإشعار البنكي ده 📲\n` +
      `${type === "expense" ? "💸" : "💰"} ${parsed.amountEgp} جنيه\n` +
      `📝 ${parsed.description} (${parsed.category})\n` +
      `🏦 الحساب: ${acc.name}\n\nتأكيد التسجيل؟`,
  };
}

/**
 * Split a message carrying several independent requests into separate
 * requests. "سجل 75 سجائر و 50 قهوة" => ["سجل 75 سجائر", "سجل 50 قهوة"].
 * The connector only splits before a command verb or a new money amount,
 * so descriptions like "قهوة وشاي" stay intact.
 */

export function splitAssistantRequests(input: string): string[] {
  const text = input.trim().replace(/[؛;]/g, "،");
  if (!text) return [];
  const parts = text
    .split(/(?:\s+|^)[،,]?\s*و\s*(?=(?:سجل|سجلي|صرفت|دخلت|دخلي|جالي|جاتلي|قبضت|كسبت|اشتريت|دفعت|ضيف|اضيف|حط|اعمل|امسح|احذف|حولت|حول|حوّل|حوّش|نقلت|انقل|ابعت|قولي|قول|وريني|أريني|[0-9٠-٩]))/i)
    .map((p) => p.trim().replace(/[،,؛]+\s*$/, ""))
    .filter(Boolean);
  if (parts.length <= 1) return [text];

  const leadingVerb = text.match(/^(سجل|سجلي|صرفت|دخلت|جالي|قبضت|اشتريت|دفعت|ضيف|اضيف|حط|اعمل|امسح|احذف)/i)?.[1];
  return parts.map((part, i) => {
    if (i === 0 || !leadingVerb) return part;
    // "و 50 قهوة" inherits the previous verb so the local parser sees a
    // complete command instead of a bare amount.
    if (/^[0-9٠-٩]/.test(part)) return `${leadingVerb} ${part}`;
    return part;
  });
}
