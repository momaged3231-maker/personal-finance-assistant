"use client";

import { useState } from "react";
import { X, ArrowUpLeft, Check, Briefcase, PlusCircle } from "lucide-react";
import { getTodayDateString } from "@/lib/types";

interface Account {
  id: number;
  name: string;
}

interface IncomeModalProps {
  isOpen: boolean;
  onClose: () => void;
  accounts: Account[];
  onSuccess: () => void;
  /** User's configured monthly salary (EGP) for the salary quick-fill. */
  monthlySalary?: number;
}

export default function IncomeModal({
  isOpen,
  onClose,
  accounts,
  onSuccess,
  monthlySalary,
}: IncomeModalProps) {
  const [category, setCategory] = useState("دخل إضافي");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [accountId, setAccountId] = useState(
    accounts.find((a) => a.name.includes("كاش"))?.id || accounts[0]?.id || 1
  );
  const [date, setDate] = useState(getTodayDateString);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Keep the selected account valid across opens and refresh the date
  // (render-phase adjustment, React-recommended pattern).
  const [wasOpen, setWasOpen] = useState(false);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      if (!accounts.some((a) => a.id === accountId)) {
        setAccountId(accounts.find((a) => a.name.includes("كاش"))?.id || accounts[0]?.id || 1);
      }
      setDate(getTodayDateString());
    }
  }

  if (!isOpen) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!amount || parseFloat(amount) <= 0) {
      setError("من فضلك أدخل مبلغ صحيح");
      return;
    }

    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_income",
          amountEgp: parseFloat(amount),
          description: description.trim() || category,
          category,
          accountId,
          date,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "فشل تسجيل الدخل");

      setAmount("");
      setDescription("");
      onSuccess();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "حدث خطأ أثناء الحفظ");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-(--sahby-surface) border border-slate-800 rounded-3xl w-full max-w-lg overflow-hidden shadow-2xl shadow-emerald-950/20">
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-slate-800/80 bg-emerald-500/5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
              <ArrowUpLeft className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-white">تسجيل دخل جديد</h3>
              <p className="text-xs text-slate-400">سجّل المرتب أو أي دخل إضافي بالمبلغ اللي استلمته فعلاً</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-400 text-sm">
              {error}
            </div>
          )}

          {/* Source Selection */}
          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-2">
              مصدر الدخل
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setCategory("مرتب");
                  setAmount(monthlySalary && monthlySalary > 0 ? String(monthlySalary) : "12000");
                }}
                className={`flex flex-col items-center gap-1.5 p-3 rounded-2xl border text-sm font-bold transition-all ${
                  category === "مرتب"
                    ? "bg-emerald-500/20 border-emerald-500/60 text-emerald-400 shadow-lg shadow-emerald-500/10"
                    : "bg-slate-900/60 border-slate-800 text-slate-400 hover:bg-slate-800"
                }`}
              >
                <Briefcase className="w-4 h-4" />
                <span>المرتب</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setCategory("دخل إضافي");
                  setAmount("");
                }}
                className={`flex flex-col items-center gap-1.5 p-3 rounded-2xl border text-sm font-bold transition-all ${
                  category === "دخل إضافي"
                    ? "bg-emerald-500/20 border-emerald-500/60 text-emerald-400 shadow-lg shadow-emerald-500/10"
                    : "bg-slate-900/60 border-slate-800 text-slate-400 hover:bg-slate-800"
                }`}
              >
                <PlusCircle className="w-4 h-4" />
                <span>دخل إضافي</span>
              </button>
            </div>
          </div>

          {/* Amount to Record */}
          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-2">
              المبلغ الفعلي للدخل (الذي سينزل في رصيدك)
            </label>
            <div className="relative">
              <input
                type="number"
                step="any"
                required
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full text-3xl font-extrabold px-4 py-3 bg-slate-900/90 border border-slate-700/80 rounded-2xl text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
              />
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-sm">
                ج.م
              </span>
            </div>
          </div>

          {/* Description */}
          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1.5">
              الوصف (اختياري)
            </label>
            <input
              type="text"
              placeholder={category === "مرتب" ? "مثال: مرتب شهر ديسمبر" : "مثال: بيع متاع قديم، هدية، دخل حر..."}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-slate-900/80 border border-slate-700/70 rounded-xl text-white placeholder-slate-500 text-sm focus:outline-none focus:border-emerald-500"
            />
          </div>

          {/* Account & Date */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                إيداع في حساب
              </label>
              <select
                value={accountId}
                onChange={(e) => setAccountId(Number(e.target.value))}
                className="w-full px-3.5 py-2.5 bg-slate-900/80 border border-slate-700/70 rounded-xl text-white text-sm focus:outline-none focus:border-emerald-500"
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                التاريخ
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-900/80 border border-slate-700/70 rounded-xl text-white text-sm focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {/* Submit */}
          <div className="pt-2">
            <button
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center gap-2 py-3.5 px-4 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold text-base shadow-lg shadow-emerald-600/30 transition-all duration-200 disabled:opacity-50"
            >
              {loading ? (
                <span>جاري الحفظ...</span>
              ) : (
                <>
                  <Check className="w-5 h-5" />
                  <span>تأكيد تسجيل الدخل</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
