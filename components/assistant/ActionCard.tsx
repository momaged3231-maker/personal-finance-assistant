"use client";

// One confirmation card per assistant action (extracted from ChatBox in
// the Phase-2 split). Expense/income cards let the customer edit the type
// (مصروف/دخل) and category before saving; ambiguous items are flagged.

import { Sparkles, Loader2, CheckCircle2, XCircle } from "lucide-react";
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, formatEgp, type ParsedAction } from "@/lib/types";
import Badge from "@/components/ui/Badge";
import Select from "@/components/ui/Select";

export function actionTypeLabel(type: string): string {
  const map: Record<string, string> = {
    expense: "مصروف",
    income: "دخل",
    transfer: "تحويل",
    debt_create: "دين جديد",
    debt_payment: "دفعة دين",
    debt_delete: "حذف دين",
    savings_goal_create: "هدف ادخار",
    savings_deposit: "إيداع هدف",
    savings_goal_delete: "حذف هدف",
    bill_create: "فاتورة دورية",
    budget_set: "حد ميزانية",
    transaction_delete: "حذف عملية",
    transaction_update: "تصحيح عملية",
  };
  return map[type] || "عملية";
}

export function actionTypeColor(type: string): string {
  if (type === "expense") return "chat-badge-expense";
  if (type === "income") return "chat-badge-income";
  if (type === "transfer") return "chat-badge-transfer";
  return "chat-badge-other";
}

export function actionAmountLabel(type: string): string {
  if (type === "savings_goal_create") return "الهدف المطلوب";
  if (type === "budget_set") return "الحد الشهري";
  return "المبلغ";
}

const NO_AMOUNT_TYPES = new Set(["transaction_delete", "savings_goal_delete", "debt_delete"]);
const SHOW_ACCOUNT_TYPES = new Set(["expense", "income", "transfer", "debt_payment", "savings_deposit"]);

export interface ActionDraft {
  type: string;
  category: string;
}

interface ActionCardProps {
  a: ParsedAction;
  index: number;
  total: number;
  slotId: string;
  draft?: ActionDraft;
  status?: "pending" | "failed";
  confirming: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onDraftChange: (patch: Partial<ActionDraft>) => void;
}

export default function ActionCard({
  a,
  index,
  total,
  slotId,
  draft,
  status = "pending",
  confirming,
  onConfirm,
  onCancel,
  onDraftChange,
}: ActionCardProps) {
  const failed = status === "failed";
  const effType = draft?.type || a.type;
  const effCategory = draft?.category || a.category;
  const isMoneyTx = a.type === "expense" || a.type === "income";
  const baseCats = (effType === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES) as readonly string[];
  const catOptions = baseCats.includes(effCategory) ? [...baseCats] : [effCategory, ...baseCats];

  return (
    <div
      className={`chat-action-card p-4 rounded-[20px] border space-y-3 ${
        failed ? "chat-action-card-failed" : ""
      }`}
    >
      <div className="flex items-center justify-between text-xs pb-2.5 border-b border-[var(--sahby-line)]">
        <span className="font-bold text-[var(--sahby-ink)] flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-[var(--sahby-gold)]" />
          {failed ? "فشل — أعد المحاولة" : total > 1
            ? `طلب ${index + 1} من ${total}`
            : a.type === "transaction_delete" || a.type === "debt_delete" || a.type === "savings_goal_delete"
            ? "طلب حذف"
            : a.type === "transaction_update"
            ? "اقتراح تعديل"
            : "طلب تسجيل عملية مالية"}
        </span>
        <Badge className={actionTypeColor(a.type)}>{actionTypeLabel(a.type)}</Badge>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs">
        {!NO_AMOUNT_TYPES.has(a.type) && !(a.type === "transaction_update" && a.amount === 0) && (
          <div>
            <span className="text-[var(--sahby-muted)] block text-[10px]">{actionAmountLabel(a.type)}:</span>
            <span className="font-black text-[var(--sahby-ink)] text-base">
              {formatEgp(a.type === "savings_goal_create" ? a.targetAmount || a.amount : a.amount)}
            </span>
          </div>
        )}
        <div>
          <span className="text-[var(--sahby-muted)] block text-[10px]">الوصف:</span>
          <span className="font-bold text-[var(--sahby-ink)]">{a.description}</span>
        </div>
        {SHOW_ACCOUNT_TYPES.has(a.type) && (
          <div>
            <span className="text-[var(--sahby-muted)] block text-[10px]">الحساب:</span>
            <span className="font-semibold text-[var(--sahby-ink-soft)]">
              {a.type === "transfer" ? `${a.accountName} ➔ ${a.toAccountName}` : a.accountName}
            </span>
          </div>
        )}
        <div>
          <span className="text-[var(--sahby-muted)] block text-[10px]">التصنيف:</span>
          {isMoneyTx ? (
            <Select
              value={effCategory}
              onChange={(e) => onDraftChange({ category: e.target.value })}
              aria-label="تصنيف العملية"
              className="mt-1 min-h-[44px]"
            >
              {catOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          ) : (
            <span className="font-semibold text-[var(--sahby-ink-soft)]">{a.category}</span>
          )}
        </div>
      </div>

      {isMoneyTx && (
        <div className="flex items-center gap-2">
          <label className="text-[11px] font-bold text-[var(--sahby-ink-soft)] shrink-0" htmlFor={slotId + "-type"}>
            النوع:
          </label>
          <Select
            id={slotId + "-type"}
            value={effType}
            onChange={(e) => {
              const t = e.target.value;
              onDraftChange({ type: t, category: t === "income" ? "دخل إضافي" : "أخرى" });
            }}
            aria-label="نوع العملية: مصروف أم دخل"
            className="flex-1 min-h-[44px]"
          >
            <option value="expense">مصروف</option>
            <option value="income">دخل</option>
          </Select>
        </div>
      )}

      {a.needsTypeConfirmation && (
        <p className="chat-notice-gold text-[11px] font-bold rounded-xl px-3 py-2">
          ⚠️ ده مصروف ولا دخل؟ اختار النوع والتصنيف قبل الحفظ.
        </p>
      )}

      {/* Explicit summary before saving — amount + from/to are always shown,
          including default-resolved transfers («حوّل 500» → كاش ← بنك). */}
      {a.confirmationMessage && (
        <p className="text-[11px] leading-relaxed text-[var(--sahby-ink-soft)] whitespace-pre-wrap bg-[var(--sahby-surface-2)] border border-[var(--sahby-line)] rounded-xl px-3 py-2">
          {a.confirmationMessage}
        </p>
      )}

      <div className="flex items-center gap-2 pt-1">
        <button
          onClick={onConfirm}
          disabled={confirming}
          className="chat-confirm-btn flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-2xl font-bold text-sm disabled:opacity-50 min-h-[48px]"
        >
          {confirming ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5" />
          )}
          <span>
            {failed
              ? "إعادة المحاولة"
              : ["transaction_delete", "debt_delete", "savings_goal_delete", "transaction_update"].includes(a.type)
              ? "تأكيد"
              : "تأكيد وتسجيل الآن"}
          </span>
        </button>
        <button
          onClick={onCancel}
          disabled={confirming}
          className="flex items-center justify-center gap-1 py-2 px-4 rounded-2xl bg-[var(--sahby-surface-2)] hover:border-[var(--sahby-gold)] text-[var(--sahby-ink-soft)] font-bold text-sm border border-[var(--sahby-line)] transition-colors min-h-[48px]"
        >
          <XCircle className="w-3.5 h-3.5" />
          <span>إلغاء</span>
        </button>
      </div>
    </div>
  );
}
