"use client";

import Link from "next/link";
import { PlusCircle, MinusCircle, ArrowLeftRight, Bot, Sparkles } from "lucide-react";

interface QuickActionsProps {
  onOpenIncome: () => void;
  onOpenExpense: () => void;
  onOpenTransfer: () => void;
  onOpenSmartParser: () => void;
}

export default function QuickActions({
  onOpenIncome,
  onOpenExpense,
  onOpenTransfer,
  onOpenSmartParser,
}: QuickActionsProps) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {/* + دخل */}
        <button
          onClick={onOpenIncome}
          className="flex items-center justify-center gap-2 py-3 px-2 sm:px-4 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 font-bold hover:bg-emerald-500/25 active:scale-[0.98] transition-all shadow-lg shadow-emerald-950/20 min-h-[48px] whitespace-nowrap"
        >
          <PlusCircle className="w-5 h-5" />
          <span>+ دخل</span>
        </button>

        {/* - مصروف */}
        <button
          onClick={onOpenExpense}
          className="flex items-center justify-center gap-2 py-3 px-2 sm:px-4 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-400 font-bold hover:bg-rose-500/25 active:scale-[0.98] transition-all shadow-lg shadow-rose-950/20 min-h-[48px] whitespace-nowrap"
        >
          <MinusCircle className="w-5 h-5" />
          <span>- مصروف</span>
        </button>

        {/* ↔ تحويل */}
        <button
          onClick={onOpenTransfer}
          className="flex items-center justify-center gap-2 py-3 px-2 sm:px-4 rounded-2xl bg-blue-500/15 border border-blue-500/30 text-blue-400 font-bold hover:bg-blue-500/25 active:scale-[0.98] transition-all shadow-lg shadow-blue-950/20 min-h-[48px] whitespace-nowrap"
        >
          <ArrowLeftRight className="w-5 h-5" />
          <span>↔ تحويل</span>
        </button>

        {/* 🤖 المساعد */}
        <Link
          href="/assistant"
          className="flex items-center justify-center gap-2 py-3 px-2 sm:px-4 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 font-bold hover:bg-indigo-500/25 active:scale-[0.98] transition-all shadow-lg shadow-indigo-950/20 min-h-[48px] whitespace-nowrap"
        >
          <Bot className="w-5 h-5 text-indigo-400" />
          <span>المساعد</span>
        </Link>
      </div>

      {/* Smart Parser Bar */}
      <button
        onClick={onOpenSmartParser}
        className="w-full py-2.5 px-4 rounded-2xl bg-gradient-to-r from-emerald-600/10 via-amber-600/10 to-emerald-600/10 border border-emerald-500/30 text-emerald-300 font-bold text-xs flex flex-col sm:flex-row items-stretch sm:items-center sm:justify-between gap-2 transition-all group shadow-md min-h-[44px]"
      >
        {/* items-stretch on mobile: with items-start this span collapsed to
            min-content and the Arabic sentence wrapped vertically. */}
        <span className="flex items-center gap-2 w-full sm:w-auto sm:flex-1 min-w-0">
          <Sparkles className="w-4 h-4 shrink-0 text-amber-600 group-hover:rotate-12 transition-transform" />
          <span className="leading-snug min-w-0">القارئ الذكي لإشعارات InstaPay ورسائل البنوك وفودافون كاش</span>
        </span>
        <span className="text-[11px] bg-emerald-500/15 text-emerald-300 px-2 py-1 rounded-lg border border-emerald-500/30 shrink-0 self-end sm:self-auto whitespace-nowrap">
          الصق الرسالة فوراً ⚡
        </span>
      </button>
    </div>
  );
}
