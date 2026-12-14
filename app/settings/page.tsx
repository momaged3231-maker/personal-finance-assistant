"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import {
  Settings as SettingsIcon,
  Coins,
  Wallet,
  Tags,
  Bot,
  User,
  Check,
  Plus,
  Trash2,
  AlertTriangle,
  Loader2,
  Calculator,
  Bell,
} from "lucide-react";
import { formatEgp, Account } from "@/lib/types";
import FinancialGoalCard from "@/components/FinancialGoalCard";
import GoogleAuthButton, { GoogleIcon } from "@/components/GoogleAuthButton";
import PushToggle from "@/components/PushToggle";
// NOTE: AI provider/persona/knowledge configuration lives in /super-admin
// only (owner directive) — customers get a finance product, not platform
// machinery. Their own assistant-memory notes stay in the Personal tab.

interface Category {
  id: number;
  name: string;
  type: "expense" | "income";
  icon?: string;
}

export default function SettingsPage() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"finance" | "accounts" | "categories" | "personal">("finance");

  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ text: string; type: "success" | "error" } | null>(null);

  // Financial Settings
  const [salary, setSalary] = useState("12000");
  const [shopCut, setShopCut] = useState("10");
  const [userCut, setUserCut] = useState("50");
  const [commissionEnabled, setCommissionEnabled] = useState(true);
  const [commissionMode, setCommissionMode] = useState<"net_after_shop" | "direct_percent">("net_after_shop");
  const [currency, setCurrency] = useState("ج.م");

  // Per-user memory notes (what the assistant knows about THIS user)
  const [memoryNotes, setMemoryNotes] = useState("");
  const [memorySaving, setMemorySaving] = useState(false);

  // Accounts & Categories
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);

  // New account modal / form
  const [newAccName, setNewAccName] = useState("");
  const [newAccBalance, setNewAccBalance] = useState("");

  // New category form
  const [newCatName, setNewCatName] = useState("");
  const [newCatType, setNewCatType] = useState<"expense" | "income">("expense");

  // Personal info
  const [personalInfo, setPersonalInfo] = useState<{
    name: string;
    email: string;
    phone: string;
    plan: string;
    status: string;
    created_at: string;
  } | null>(null);
  const [googleLinked, setGoogleLinked] = useState(false);
  const [personalSaving, setPersonalSaving] = useState(false);

  // Apply finance data from API to state
  function applyFinanceData(data: { accounts?: Account[]; categories?: Category[]; settings?: Record<string, string> }) {
    setAccounts(data.accounts || []);
    setCategories(data.categories || []);

    const s = data.settings || {};
    if (s.monthly_salary) setSalary(s.monthly_salary);
    if (s.maintenance_shop_cut) setShopCut(s.maintenance_shop_cut);
    if (s.maintenance_user_cut) setUserCut(s.maintenance_user_cut);
    if (s.commission_enabled !== undefined) {
      setCommissionEnabled(!["0", "false", "no", "off"].includes(String(s.commission_enabled).toLowerCase()));
    }
    if (s.commission_mode === "direct_percent" || s.commission_mode === "net_after_shop") {
      setCommissionMode(s.commission_mode);
    }
    if (s.currency_symbol) setCurrency(s.currency_symbol);
    if (s.assistant_memory !== undefined) setMemoryNotes(s.assistant_memory);
  }

  // Fetch initial settings & data
  async function loadData() {
    try {
      const res = await fetch("/api/finance");
      if (res.status === 401) {
        router.replace("/landing");
        return;
      }
      if (res.ok) {
        const data = await res.json();
        applyFinanceData(data);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    const initialLoad = async () => {
      try {
        const res = await fetch("/api/finance");
        if (res.status === 401) {
          if (active) router.replace("/landing");
          return;
        }
        if (res.ok && active) {
          const data = await res.json();
          applyFinanceData(data);
        }
      } catch (e) {
        if (active) console.error(e);
      } finally {
        if (active) setLoading(false);
      }
    };
    initialLoad();
    return () => { active = false; };
  }, [router]);

  // Load personal info + Google linkage
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const personalRes = await fetch("/api/personal");
        if (active && personalRes.ok) {
          const data = await personalRes.json();
          if (active) {
            setPersonalInfo({
              name: data.user?.name || "",
              email: data.user?.email || "",
              phone: data.user?.phone || "",
              plan: data.user?.plan || "",
              status: data.user?.status || "",
              created_at: data.user?.created_at || "",
            });
            setGoogleLinked(Boolean(data.googleLinked));
          }
        }
      } catch {
        // ignore — tab shows fallback
      }
    })();
    return () => { active = false; };
  }, []);

  function notify(text: string, type: "success" | "error" = "success") {
    setMessage({ text, type });
    setTimeout(() => setMessage(null), 3500);
  }

  // Save setting key/value (per-tenant settings row)
  async function handleSaveSetting(key: string, value: string, successMsg?: string): Promise<boolean> {
    try {
      const res = await fetch("/api/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update_setting", key, value }),
      });
      if (res.ok) {
        notify(successMsg || "تم حفظ الإعداد بنجاح!");
        return true;
      }
      notify("حدث خطأ أثناء الحفظ", "error");
    } catch {
      notify("حدث خطأ أثناء الحفظ", "error");
    }
    return false;
  }

  async function handleToggleCommission(next: boolean) {
    const previous = commissionEnabled;
    setCommissionEnabled(next); // optimistic UI
    const ok = await handleSaveSetting(
      "commission_enabled",
      next ? "1" : "0",
      next ? "تم تشغيل قواعد العمولة" : "تم إيقاف العمولة والنسب التلقائية — الدخول يُسجل كما أدخلته"
    );
    if (!ok) setCommissionEnabled(previous);
  }

  // Save personal info (name / phone)
  async function handleSavePersonal(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const elements = e.currentTarget.elements as HTMLFormControlsCollection;
    const nameInput = elements.namedItem("personal_name") as HTMLInputElement | null;
    const phoneInput = elements.namedItem("personal_phone") as HTMLInputElement | null;
    if (!nameInput?.value.trim()) {
      notify("الاسم مطلوب", "error");
      return;
    }
    setPersonalSaving(true);
    try {
      const res = await fetch("/api/personal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: nameInput.value.trim(),
          phone: phoneInput?.value.trim() || "",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "فشل الحفظ");
      notify("تم حفظ معلوماتك الشخصية بنجاح!");
      const refresh = await fetch("/api/personal");
      if (refresh.ok) {
        const fresh = await refresh.json();
        setPersonalInfo({
          name: fresh.user?.name || "",
          email: fresh.user?.email || "",
          phone: fresh.user?.phone || "",
          plan: fresh.user?.plan || "",
          status: fresh.user?.status || "",
          created_at: fresh.user?.created_at || "",
        });
        setGoogleLinked(Boolean(fresh.googleLinked));
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "فشل الحفظ", "error");
    } finally {
      setPersonalSaving(false);
    }
  }

  // Save the user's memory notes (per-user, assistant remembers forever)
  async function handleSaveMemoryNotes() {
    setMemorySaving(true);
    try {
      const res = await fetch("/api/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_setting",
          key: "assistant_memory",
          value: memoryNotes.trim(),
        }),
      });
      if (res.ok) {
        notify("تم حفظ ذاكرة المساعد — هيفتكر اللي كتبته دايماً!");
      } else {
        notify("حدث خطأ أثناء الحفظ", "error");
      }
    } catch {
      notify("حدث خطأ أثناء الحفظ", "error");
    } finally {
      setMemorySaving(false);
    }
  }

  // Account creation
  async function handleCreateAccount(e: React.FormEvent) {
    e.preventDefault();
    if (!newAccName.trim()) return;

    try {
      const res = await fetch("/api/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_account",
          name: newAccName.trim(),
          openingBalanceEgp: parseFloat(newAccBalance) || 0,
        }),
      });
      if (res.ok) {
        setNewAccName("");
        setNewAccBalance("");
        notify("تمت إضافة الحساب بنجاح!");
        loadData();
      }
    } catch {
      notify("فشل إنشاء الحساب", "error");
    }
  }

  // Account deletion
  async function handleDeleteAccount(id: number) {
    if (!confirm("هل أنت متأكد من حذف هذا الحساب؟")) return;
    try {
      const res = await fetch("/api/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_account", id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "فشل الحذف");
      notify("تم حذف الحساب بنجاح");
      loadData();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "فشل الحذف", "error");
    }
  }

  // Category creation
  async function handleCreateCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!newCatName.trim()) return;

    try {
      const res = await fetch("/api/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_category",
          name: newCatName.trim(),
          type: newCatType,
        }),
      });
      if (res.ok) {
        setNewCatName("");
        notify("تمت إضافة التصنيف بنجاح!");
        loadData();
      }
    } catch {
      notify("فشل إنشاء التصنيف", "error");
    }
  }

  // Category deletion
  async function handleDeleteCategory(id: number) {
    if (!confirm("هل تريد حذف هذا التصنيف؟")) return;
    try {
      const res = await fetch("/api/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_category", id }),
      });
      if (res.ok) {
        notify("تم حذف التصنيف");
        loadData();
      }
    } catch {
      notify("فشل الحذف", "error");
    }
  }

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] gap-3 text-slate-400">
        <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
        <span className="text-sm">جاري تحميل إعدادات النظام...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Page Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-white flex items-center gap-2">
            <SettingsIcon className="w-6 h-6 text-blue-400" />
            <span>إعدادات النظام</span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            تحكم كامل في الحسابات، التصنيفات، الرواتب والعمولات، وإعدادات المساعد الذكي
          </p>
        </div>

        {message && (
          <div
            className={`px-3 py-1.5 rounded-xl text-xs font-bold animate-in fade-in duration-200 ${
              message.type === "success"
                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                : "bg-rose-500/20 text-rose-300 border border-rose-500/30"
            }`}
          >
            {message.text}
          </div>
        )}
      </div>

      {/* Marketing goal nudge */}
      <FinancialGoalCard />

      {/* Tabs Navigation */}
      <div className="flex items-center gap-2 overflow-x-auto pb-2 border-b border-slate-800 scrollbar-none">
        {[
          { id: "finance", label: "الرواتب والعمولات", icon: Coins },
          { id: "accounts", label: "إدارة الحسابات", icon: Wallet },
          { id: "categories", label: "التصنيفات", icon: Tags },
          { id: "personal", label: "المعلومات الشخصية", icon: User },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as typeof activeTab)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-bold whitespace-nowrap transition-all ${
                isActive
                  ? "bg-blue-600 text-white shadow-lg shadow-blue-600/30"
                  : "bg-slate-900/80 text-slate-400 hover:text-slate-200 hover:bg-slate-800 border border-slate-800"
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: SALARY & MAINTENANCE RULES */}
      {activeTab === "finance" && (
        <div className="glass-card p-6 rounded-3xl space-y-6">
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Coins className="w-5 h-5 text-emerald-400" />
            إعدادات الراتب وقواعد حساب العمولات والنسب
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Monthly Salary */}
            <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-2">
              <label className="block text-xs font-bold text-slate-300">
                المرتب الشهري الافتراضي
              </label>
              <div className="relative">
                <input
                  type="number"
                  value={salary}
                  onChange={(e) => setSalary(e.target.value)}
                  className="w-full text-xl font-bold px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-white focus:outline-none focus:border-emerald-500"
                />
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">
                  ج.م / شهر
                </span>
              </div>
              <button
                onClick={() => handleSaveSetting("monthly_salary", salary, "تم تحديث المرتب الافتراضي")}
                className="w-full py-2 rounded-xl bg-emerald-600/20 border border-emerald-500/30 text-emerald-400 text-xs font-bold hover:bg-emerald-600/30 transition-all cursor-pointer"
              >
                تحديث قيمة المرتب
              </button>
            </div>

            {/* Currency Symbol */}
            <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-2">
              <label className="block text-xs font-bold text-slate-300">
                رمز العملة المعروض
              </label>
              <input
                type="text"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full text-xl font-bold px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-white focus:outline-none focus:border-emerald-500"
              />
              <button
                onClick={() => handleSaveSetting("currency_symbol", currency, "تم تحديث رمز العملة")}
                className="w-full py-2 rounded-xl bg-emerald-600/20 border border-emerald-500/30 text-emerald-400 text-xs font-bold hover:bg-emerald-600/30 transition-all cursor-pointer"
              >
                حفظ رمز العملة
              </button>
            </div>
          </div>

          {/* General Commission Settings */}
          <div className="p-5 rounded-2xl bg-emerald-950/20 border border-emerald-500/30 space-y-4">
            <h3 className="text-sm font-bold text-emerald-300 flex items-center gap-2">
              <Calculator className="w-4 h-4 text-emerald-400" />
              قواعد حساب العمولة والنسب التلقائية
            </h3>
            <button
              type="button"
              role="switch"
              aria-checked={commissionEnabled}
              onClick={() => handleToggleCommission(!commissionEnabled)}
              className={`w-full flex items-center justify-between gap-3 p-3 rounded-xl border min-h-[44px] transition-all cursor-pointer ${
                commissionEnabled
                  ? "bg-emerald-500/10 border-emerald-500/40"
                  : "bg-slate-800/50 border-slate-700"
              }`}
            >
              <span className="flex flex-col items-start gap-0.5">
                <span className="text-xs font-bold text-white">تفعيل العمولة والنسب التلقائية</span>
                <span className="text-[10px] text-slate-400">
                  {commissionEnabled ? "شغّالة — الحاسبة بتحسب نصيبك تلقائياً" : "مقفولة — المبلغ بيتسجل كما أدخلته"}
                </span>
              </span>
              <span
                className={`relative w-11 h-6 rounded-full shrink-0 transition-colors ${
                  commissionEnabled ? "bg-emerald-500" : "bg-slate-600"
                }`}
              >
                <span
                  className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${
                    commissionEnabled ? "right-0.5" : "right-[22px]"
                  }`}
                />
              </span>
            </button>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">طريقة الحساب</label>
              <select
                value={commissionMode}
                onChange={(e) => setCommissionMode(e.target.value as "net_after_shop" | "direct_percent")}
                disabled={!commissionEnabled}
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-sm focus:outline-none focus:border-emerald-500 disabled:opacity-50"
              >
                <option value="net_after_shop">(الإجمالي − خصم المكان) × نصيبك</option>
                <option value="direct_percent">نسبة مباشرة من الإجمالي (بدون خصم مكان)</option>
              </select>
            </div>

            <p className="text-xs text-slate-400">
              {commissionMode === "direct_percent"
                ? "القاعدة المختارة: إجمالي المبلغ × نسبة نصيبك المستحق."
                : "القاعدة المعتمدة: (المبلغ الإجمالي − نسبة خصم المكان / المحل / الشريك) × نسبة نصيبك المستحق"}
            </p>

            <div className={`grid grid-cols-1 sm:grid-cols-2 gap-4 ${commissionEnabled ? "" : "opacity-50 pointer-events-none"}`}>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  نسبة خصم المكان / المحل / الشريك (%)
                </label>
                <div className="relative">
                  <input
                    type="number"
                    value={shopCut}
                    onChange={(e) => setShopCut(e.target.value)}
                    className="w-full font-bold px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white focus:outline-none focus:border-emerald-500"
                  />
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">
                    %
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  نسبة نصيبك من صافي المبلغ (%)
                </label>
                <div className="relative">
                  <input
                    type="number"
                    value={userCut}
                    onChange={(e) => setUserCut(e.target.value)}
                    className="w-full font-bold px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white focus:outline-none focus:border-emerald-500"
                  />
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">
                    %
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={!commissionEnabled}
              onClick={async () => {
                await handleSaveSetting("maintenance_shop_cut", shopCut);
                await handleSaveSetting("commission_mode", commissionMode);
                await handleSaveSetting("maintenance_user_cut", userCut, "تم حفظ قواعد ونسب العمولة الجديدة");
              }}
              className="py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs shadow-md shadow-emerald-600/20 transition-all cursor-pointer min-h-[44px]"
            >
              حفظ وتطبيق قواعد العمولة الجديدة
            </button>
          </div>
        </div>
      )}

      {/* TAB 3: ACCOUNTS MANAGEMENT */}
      {activeTab === "accounts" && (
        <div className="space-y-6">
          <div className="glass-card p-6 rounded-3xl space-y-4">
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Wallet className="w-5 h-5 text-sky-400" />
              الحسابات المالية الحالية ({accounts.length})
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {accounts.map((acc) => (
                <div
                  key={acc.id}
                  className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 flex items-center justify-between"
                >
                  <div>
                    <span className="text-sm font-bold text-white block">{acc.name}</span>
                    <span className="text-xs text-slate-400">
                      الرصيد الحالي: {formatEgp(acc.balance)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {/* Disallow deleting core accounts */}
                    {!["الكاش", "البنك", "فودافون كاش"].includes(acc.name) && (
                      <button
                        onClick={() => handleDeleteAccount(acc.id)}
                        className="p-2 rounded-xl text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                        title="حذف الحساب"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Add new account form */}
            <form onSubmit={handleCreateAccount} className="pt-4 border-t border-slate-800 space-y-3">
              <h3 className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-blue-400" />
                إضافة حساب أو محفظة جديدة (مثلاً: InstaPay، بنك مصر، اتصالات كاش...)
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  placeholder="اسم الحساب الجديد (مثال: محفظة انستاباي)"
                  value={newAccName}
                  onChange={(e) => setNewAccName(e.target.value)}
                  className="px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white text-sm focus:outline-none focus:border-blue-500"
                />
                <input
                  type="number"
                  placeholder="رصيد افتتاحي (اختياري)"
                  value={newAccBalance}
                  onChange={(e) => setNewAccBalance(e.target.value)}
                  className="px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white text-sm focus:outline-none focus:border-blue-500"
                />
              </div>

              <button
                type="submit"
                className="py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow-md shadow-blue-600/20 transition-all"
              >
                + حفظ الحساب الجديد
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 4: CATEGORIES MANAGEMENT */}
      {activeTab === "categories" && (
        <div className="glass-card p-6 rounded-3xl space-y-6">
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Tags className="w-5 h-5 text-purple-400" />
            إدارة تصنيفات المصروفات والإيرادات
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Expense Categories */}
            <div className="space-y-3">
              <span className="text-xs font-bold text-rose-400 block pb-1 border-b border-rose-500/20">
                تصنيفات المصروفات
              </span>
              <div className="flex flex-wrap gap-2">
                {categories
                  .filter((c) => c.type === "expense")
                  .map((cat) => (
                    <div
                      key={cat.id}
                      className="px-3 py-1.5 rounded-xl bg-slate-900/80 border border-slate-800 text-slate-200 text-xs flex items-center gap-2"
                    >
                      <span>{cat.name}</span>
                      <button
                        onClick={() => handleDeleteCategory(cat.id)}
                        className="text-slate-500 hover:text-rose-400"
                      >
                        ×
                      </button>
                    </div>
                  ))}
              </div>
            </div>

            {/* Income Categories */}
            <div className="space-y-3">
              <span className="text-xs font-bold text-emerald-400 block pb-1 border-b border-emerald-500/20">
                تصنيفات الإيرادات
              </span>
              <div className="flex flex-wrap gap-2">
                {categories
                  .filter((c) => c.type === "income")
                  .map((cat) => (
                    <div
                      key={cat.id}
                      className="px-3 py-1.5 rounded-xl bg-slate-900/80 border border-slate-800 text-slate-200 text-xs flex items-center gap-2"
                    >
                      <span>{cat.name}</span>
                      <button
                        onClick={() => handleDeleteCategory(cat.id)}
                        className="text-slate-500 hover:text-rose-400"
                      >
                        ×
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          </div>

          {/* Add Category Form */}
          <form onSubmit={handleCreateCategory} className="pt-4 border-t border-slate-800 space-y-3">
            <h3 className="text-xs font-bold text-slate-300">إضافة تصنيف جديد</h3>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <input
                type="text"
                required
                placeholder="اسم التصنيف (مثال: صيانة سيارة، فواتير كهربا...)"
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                className="flex-1 w-full px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white text-sm focus:outline-none focus:border-purple-500"
              />
              <select
                value={newCatType}
                onChange={(e) => setNewCatType(e.target.value as "expense" | "income")}
                className="w-full sm:w-40 px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white text-sm focus:outline-none focus:border-purple-500"
              >
                <option value="expense">مصروف</option>
                <option value="income">دخل</option>
              </select>
              <button
                type="submit"
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold text-xs whitespace-nowrap shadow-md shadow-purple-600/20"
              >
                + إضافة التصنيف
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 6: PERSONAL INFO */}
      {activeTab === "personal" && (
        <div className="glass-card p-6 rounded-3xl space-y-6">
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <User className="w-5 h-5 text-sky-400" />
            معلوماتك الشخصية
          </h2>

          {!personalInfo ? (
            <p className="text-xs text-slate-400">تعذر تحميل المعلومات الشخصية. حاول تحديث الصفحة.</p>
          ) : (
            <>
              {/* Read-only profile data */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800">
                  <span className="text-[11px] font-bold text-slate-400 block mb-1">البريد الإلكتروني</span>
                  <span className="text-sm font-bold text-white break-all" dir="ltr">{personalInfo.email}</span>
                </div>
                <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800">
                  <span className="text-[11px] font-bold text-slate-400 block mb-1">الخطة الحالية</span>
                  <span className="text-sm font-bold text-white">{personalInfo.plan}</span>
                </div>
                <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800">
                  <span className="text-[11px] font-bold text-slate-400 block mb-1">حالة الحساب</span>
                  <span className="text-sm font-bold text-emerald-400">{personalInfo.status}</span>
                </div>
                <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800">
                  <span className="text-[11px] font-bold text-slate-400 block mb-1">تاريخ الانضمام</span>
                  <span className="text-sm font-bold text-white" dir="ltr">
                    {personalInfo.created_at
                      ? new Date(personalInfo.created_at).toLocaleDateString("ar-EG")
                      : "—"}
                  </span>
                </div>
              </div>

              {/* Editable form — saved to Supabase */}
              <form
                key={`${personalInfo.name}-${personalInfo.phone}`}
                onSubmit={handleSavePersonal}
                className="pt-4 border-t border-slate-800 space-y-3"
              >
                <h3 className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                  <Check className="w-4 h-4 text-sky-400" />
                  تعديل بياناتك (تُحفظ في قواعد البيانات على Supabase)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    name="personal_name"
                    required
                    defaultValue={personalInfo.name}
                    placeholder="الاسم الكامل"
                    className="px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white text-sm focus:outline-none focus:border-sky-500"
                  />
                  <input
                    type="tel"
                    name="personal_phone"
                    defaultValue={personalInfo.phone}
                    placeholder="رقم الهاتف (اختياري)"
                    dir="ltr"
                    className="px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white text-sm focus:outline-none focus:border-sky-500"
                  />
                </div>
                <button
                  type="submit"
                  disabled={personalSaving}
                  className="py-2.5 px-4 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-bold text-xs shadow-md shadow-sky-600/20 transition-all"
                >
                  {personalSaving ? "جارٍ الحفظ..." : "حفظ المعلومات الشخصية"}
                </button>
              </form>

              {/* Assistant memory notes (per-user) */}
              <div className="pt-4 border-t border-slate-800">
                <div className="p-5 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-3">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Bot className="w-4 h-4 text-indigo-400" />
                    ذاكرة المساعد عني
                  </h3>
                  <p className="text-xs text-slate-400">
                    اكتب أي حاجة عاوز المساعد يفتكرها عنك دايماً (مرتبي أول الشهر، بشرب قهوة الصبح، أهدافي...) — تُحقن في رسائله تلقائياً مع كل سؤال.
                  </p>
                  <textarea
                    value={memoryNotes}
                    onChange={(e) => setMemoryNotes(e.target.value)}
                    rows={4}
                    placeholder="مثال: مرتبي بيوصل أول الشهر 15 ألف. بشرب قهوة يومياً بـ 30 جنيه. بهوول على توفير 50 ألف لجهاز..."
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-white text-sm focus:outline-none focus:border-indigo-500 resize-y"
                  />
                  <button
                    onClick={handleSaveMemoryNotes}
                    disabled={memorySaving}
                    className="py-2 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold shadow-md shadow-indigo-600/20 transition-all cursor-pointer"
                  >
                    {memorySaving ? "جارٍ الحفظ..." : "حفظ ذاكرة المساعد"}
                  </button>
                </div>
              </div>

              {/* Google linkage */}
              <div className="pt-4 border-t border-slate-800">
                <div className="p-5 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-3">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <GoogleIcon className="w-4 h-4" />
                    ربط حسابي بجوجل
                  </h3>
                  <p className="text-xs text-slate-400">
                    {googleLinked
                      ? "حسابك مرتبط بجوجل — بياناتك محفوظة ومتزامنة في قواعد البيانات لدينا على Supabase."
                      : "اربط حسابك بجوجل لحفظ بياناتك المعلوماتية والاستفادة من الدخول السريع بنقرة واحدة."}
                  </p>
                  <div
                    className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-[11px] font-bold ${
                      googleLinked
                        ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                        : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                    }`}
                  >
                    {googleLinked ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5" />
                    )}
                    {googleLinked ? "مرتبط بجوجل" : "غير مرتبط بعد"}
                  </div>
                  {!googleLinked && (
                    <div className="max-w-xs pt-1">
                      <GoogleAuthButton mode="login" returnTo="/settings" />
                    </div>
                  )}
                </div>
              </div>

              {/* Push notifications */}
              <div className="pt-4 border-t border-slate-800">
                <div className="p-5 rounded-2xl bg-slate-900/60 border border-slate-800 flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <h3 className="text-sm font-bold text-white flex items-center gap-2">
                      <Bell className="w-4 h-4 text-sky-400" />
                      إشعارات الفواتير والجمعيات
                    </h3>
                    <p className="text-xs text-slate-400 mt-1">
                      تنبيه يومي على موبايلك لو فيه فاتورة أو قسط جمعية مستحق — من غير فتح التطبيق.
                    </p>
                  </div>
                  <PushToggle />
                </div>
              </div>
            </>
          )}
        </div>
      )}

      </div>
  );
}
