"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import DailySummaryCards from "@/components/dashboard/DailySummaryCards";
import BalanceCards from "@/components/dashboard/BalanceCards";
import RecentTransactions from "@/components/dashboard/RecentTransactions";
import AssistantTeaser from "@/components/dashboard/AssistantTeaser";
import QuickActions from "@/components/dashboard/QuickActions";
import ExpenseModal from "@/components/transactions/ExpenseModal";
import IncomeModal from "@/components/transactions/IncomeModal";
import TransferModal from "@/components/transactions/TransferModal";
import SmartParserModal from "@/components/dashboard/SmartParserModal";
import { getCached, setCached } from "@/lib/client-cache";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import Sparkline from "@/components/dashboard/Sparkline";
import BulletBar from "@/components/dashboard/BulletBar";
import {
  Loader2,
  Share2,
  Printer,
  Users,
  Target,
  ArrowUpRight,
} from "lucide-react";
import { Account, Transaction, formatEgp, CategoryBudgetItem } from "@/lib/types";

interface DashboardData {
  accounts: Account[];
  todaySummary: {
    income: number;
    expense: number;
    net: number;
  };
  recentTransactions: Transaction[];
  totalBalance: number;
  settings?: Record<string, string>;
  /** Phase-3 dashboard v2 fields (obligations-aware hero + budgets + sparkline). */
  available?: number;
  totalObligations?: number;
  budgets?: CategoryBudgetItem[];
  dailySparkline?: Array<{ date: string; expense: number; net: number }>;
  topCategories?: Array<{ category: string; total: number }>;
}

export default function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(() => getCached<DashboardData>("finance", 60_000));
  const [loading, setLoading] = useState(() => !getCached<DashboardData>("finance", 60_000));

  // Modals state
  const [isExpenseOpen, setIsExpenseOpen] = useState(false);
  const [isIncomeOpen, setIsIncomeOpen] = useState(false);
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const [isSmartParserOpen, setIsSmartParserOpen] = useState(false);

  // Sharing state
  const [sharing, setSharing] = useState(false);

  const fetchDashboard = useCallback(async () => {
    // Cache paint happens via the useState initializers above; here we always
    // revalidate in the background (no synchronous setState in effects).
    try {
      const res = await fetch("/api/finance", { cache: "no-store" });
      if (res.status === 401) {
        window.location.href = "/landing";
        return;
      }
      if (res.ok) {
        const json = await res.json();
        setCached("finance", json);
        setData(json);
      }
    } catch (e) {
      console.error("Failed to load dashboard data", e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // fetchDashboard only setStates after the fetch resolves (cache paint
    // comes from the useState initializers) — no synchronous cascade.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchDashboard();
  }, [fetchDashboard]);

  // Dynamic greeting — derived once at mount (no syncing effect).
  const [greeting] = useState(() => {
    const hour = new Date().getHours();
    return hour >= 4 && hour < 13 ? "صباح الخير 👋" : "مساء الخير 👋";
  });

  const handleShareWhatsApp = async () => {
    try {
      setSharing(true);
      const res = await fetch("/api/finance?view=whatsapp");
      const json = await res.json();
      if (json.text) {
        const url = `https://api.whatsapp.com/send?text=${json.text}`;
        window.open(url, "_blank");
      }
    } catch (e) {
      console.error(e);
    } finally {
      setSharing(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  if (loading || !data) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3 text-slate-400">
        <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
        <span className="text-sm">جاري تحميل بياناتك المالية...</span>
      </div>
    );
  }

  const topCategories = [...(data.topCategories || [])]
    .filter((c) => c.total > 0)
    .sort((x, y) => y.total - x.total)
    .slice(0, 3);

  return (
    <div className="space-y-5 animate-in fade-in duration-100">
      {/* Editorial hero + Available-money tile — Warm Arabic Editorial × Bento v2 */}
      <div className="bento-grid">
      <Card as="header" className="bento-hero flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="editorial-kicker">صحبي · متابعتك المالية</span>
          <h1 className="editorial-title mt-2 text-2xl sm:text-3xl">
            {greeting}
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            إليك ملخص وضعك المالي وحساباتك اليوم
          </p>
          <hr className="gold-rule mt-3 mb-0 w-40" />
        </div>

        {/* Export / WhatsApp Buttons */}
        <div className="flex items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            onClick={handleShareWhatsApp}
            disabled={sharing}
            title="مشاركة ملخص اليوم عبر واتساب"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span>{sharing ? "جاري التجهيز..." : "تقرير واتساب"}</span>
          </Button>

          <Button
            variant="secondary"
            size="sm"
            onClick={handlePrint}
            title="طباعة وتصدير التقرير PDF"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>طباعة PDF</span>
          </Button>
        </div>
      </Card>

      {/* Available-money hero tile (2x2 feel at xl next to the greeting) */}
      <section className="bento-card bento-third" aria-label="المتاح لك بعد الالتزامات">
        <span className="editorial-kicker">المتاح لك</span>
        <p className="ink-stat mt-2 text-3xl font-black">{formatEgp(data.available ?? data.totalBalance)}</p>
        <p className="text-[11px] text-slate-400 mt-1">
          إجمالي الفلوس: {formatEgp(data.totalBalance)} · التزامات الشهر: {formatEgp(data.totalObligations ?? 0)}
        </p>
        <Sparkline values={(data.dailySparkline || []).map((d) => d.expense)} className="mt-3" />
        <p className="text-[10px] text-slate-500 mt-1">مصروفات آخر 14 يوم</p>
      </section>
      </div>

      <div className="bento-grid">
      {/* Large Cards: دخل النهارده - مصروف النهارده - صافي النهارده */}
      <section className="bento-card bento-wide">
        <DailySummaryCards summary={data.todaySummary} />
      </section>

      {/* Budget bullets (Phase-3 v2): worst categories first, target markers */}
      {data.budgets && data.budgets.length > 0 && (
        <section className="bento-card bento-wide">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">حدود الميزانية</h3>
            <Link href="/analytics#budgets" className="text-[11px] font-bold text-emerald-300 hover:underline">
              كل التحليلات
            </Link>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 mt-3">
            {[...data.budgets]
              .sort((x, y) => y.percentage - x.percentage)
              .slice(0, 4)
              .map((b) => (
                <BulletBar key={b.category} label={b.category} spent={b.spent_amount} limit={b.monthly_limit} format={formatEgp} />
              ))}
          </div>
        </section>
      )}

      {/* Top expense categories this month */}
      {topCategories.length > 0 && (
        <section className="bento-card bento-wide">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">أكبر تصنيف مصاريف الشهر ده</h3>
            <Link href="/analytics" className="text-[11px] font-bold text-emerald-300 hover:underline">
              كل التحليلات
            </Link>
          </div>
          <div className="space-y-3 mt-3">
            {topCategories.map((c) => {
              const max = topCategories[0]?.total || 1;
              return (
                <div key={c.category}>
                  <div className="flex items-baseline justify-between text-xs mb-1">
                    <span className="font-bold text-slate-200">{c.category}</span>
                    <span className="ink-stat font-bold">{formatEgp(c.total)}</span>
                  </div>
                  <div className="h-2.5 rounded-full bg-slate-200/70 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-l from-[var(--color-accent)] to-[var(--color-brand)] transition-all duration-500"
                      style={{ width: `${Math.max(4, Math.round((c.total / max) * 100))}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Quick Navigation to New Features (الجمعيات والديون والأهداف) */}
      <section className="bento-card bento-wide grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Link
          href="/debts"
          className="glass-panel p-4 rounded-3xl border border-indigo-500/30 bg-indigo-950/20 hover:border-indigo-500/50 transition-all flex items-center justify-between group"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-500/20 text-indigo-400 flex items-center justify-center border border-indigo-500/30 group-hover:scale-105 transition-transform">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-xs font-bold text-white group-hover:text-indigo-300 transition-colors">
                الجمعيات الشهرية والديون
              </h4>
              <p className="text-[11px] text-slate-400">
                متابعة مواعيد السداد والقبض وما لك وما عليك
              </p>
            </div>
          </div>
          <ArrowUpRight className="w-4 h-4 text-indigo-400 group-hover:translate-x-[-2px] transition-transform" />
        </Link>

        <Link
          href="/goals"
          className="glass-panel p-4 rounded-3xl border border-amber-500/30 bg-amber-950/20 hover:border-amber-500/50 transition-all flex items-center justify-between group"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 group-hover:scale-105 transition-transform">
              <Target className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-xs font-bold text-white group-hover:text-amber-300 transition-colors">
                أهداف التوفير وصندوق الطوارئ
              </h4>
              <p className="text-[11px] text-slate-400">
                خطط لأهدافك المستقبلية ومعدل الادخار
              </p>
            </div>
          </div>
          <ArrowUpRight className="w-4 h-4 text-amber-400 group-hover:translate-x-[-2px] transition-transform" />
        </Link>
      </section>

      {/* Account Balances: الكاش - البنك - Vodafone Cash */}
      <section className="bento-card bento-half">
        <BalanceCards
          accounts={data.accounts}
          totalBalance={data.totalBalance}
        />
      </section>

      {/* Quick Actions Bar — MUST span the full bento grid width. Without
          bento-wide it occupies a single 1/12 column and its inner text
          collapses into a vertical column (the owner's screenshot). */}
      <section className="bento-card bento-wide sticky top-2 z-20 backdrop-blur-md p-2">
        <QuickActions
          onOpenIncome={() => setIsIncomeOpen(true)}
          onOpenExpense={() => setIsExpenseOpen(true)}
          onOpenTransfer={() => setIsTransferOpen(true)}
          onOpenSmartParser={() => setIsSmartParserOpen(true)}
        />
      </section>

      {/* AI Assistant Preview Card */}
      <section className="bento-card bento-half">
        <AssistantTeaser />
      </section>

      {/* Recent Transactions */}
      <section className="bento-card bento-wide">
        <RecentTransactions
          transactions={data.recentTransactions}
          accounts={data.accounts}
          onTransactionDeleted={fetchDashboard}
          onTransactionUpdated={fetchDashboard}
        />
      </section>
      </div>
      {/* /bento-grid */}

      {/* Modals */}
      <ExpenseModal
        isOpen={isExpenseOpen}
        onClose={() => setIsExpenseOpen(false)}
        accounts={data.accounts}
        onSuccess={fetchDashboard}
      />

      <IncomeModal
        isOpen={isIncomeOpen}
        onClose={() => setIsIncomeOpen(false)}
        accounts={data.accounts}
        onSuccess={fetchDashboard}
        monthlySalary={
          data.settings?.monthly_salary && Number(data.settings.monthly_salary) > 0
            ? Number(data.settings.monthly_salary)
            : undefined
        }
      />

      <TransferModal
        isOpen={isTransferOpen}
        onClose={() => setIsTransferOpen(false)}
        accounts={data.accounts}
        onSuccess={fetchDashboard}
      />

      <SmartParserModal
        isOpen={isSmartParserOpen}
        onClose={() => setIsSmartParserOpen(false)}
        accounts={data.accounts}
        onSuccess={fetchDashboard}
      />
    </div>
  );
}