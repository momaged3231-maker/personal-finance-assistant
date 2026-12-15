// Bullet chart for budget-vs-target (ui-ux-pro-max chart guidance):
// qualitative zones 0–50 / 50–80 / 80–100+, the performance fill, and a
// target marker at the limit. Text labels carry the meaning; color is
// supplementary. Amounts are piastres; `format` renders them for display.

export function budgetPercent(spent: number, limit: number): number {
  if (!limit || limit <= 0) return 0;
  return Math.round((spent / limit) * 100);
}

export default function BulletBar({
  label,
  spent,
  limit,
  format,
}: {
  label?: string;
  spent: number;
  limit: number;
  format: (piastres: number) => string;
}) {
  const pct = budgetPercent(spent, limit);
  const fillPct = Math.min(100, pct);
  const fillColor =
    pct >= 100 ? "bg-rose-500" : pct >= 80 ? "bg-amber-500" : "bg-emerald-500";
  const remaining = limit - spent;

  return (
    <div className="space-y-1.5">
      {label && (
        <div className="flex items-baseline justify-between gap-2 text-xs">
          <span className="font-bold text-slate-200">{label}</span>
          <span className="text-slate-400">
            {format(spent)} / {format(limit)}
          </span>
        </div>
      )}
      <div
        className="relative h-3 rounded-full overflow-hidden bg-slate-200/70 border border-slate-300/60"
        role="img"
        aria-label={`${label || "ميزانية"}: تم صرف ${pct}% من الحد`}
      >
        {/* Qualitative zones */}
        <span className="absolute inset-y-0 right-0 w-1/2 bg-emerald-500/10" />
        <span className="absolute inset-y-0 right-1/2 w-[30%] bg-amber-500/15" />
        <span className="absolute inset-y-0 left-0 w-[20%] bg-rose-500/15" />
        {/* Performance fill (RTL: grows from the right/start) */}
        <span
          className={`absolute inset-y-0 right-0 ${fillColor} transition-all duration-500`}
          style={{ width: `${fillPct}%` }}
        />
        {/* Zone ticks at 50% and 80% */}
        <span className="absolute inset-y-0 right-1/2 w-px bg-white/80" />
        <span className="absolute inset-y-0 right-[80%] w-px bg-white/80" />
        {/* Target marker at 100% */}
        <span className="absolute -inset-y-0.5 left-0 w-[3px] bg-[var(--color-ink)] rounded" />
      </div>
      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <span>الاستهلاك {pct}%</span>
        <span>{remaining >= 0 ? `متبقي ${format(remaining)}` : `تجاوز ${format(Math.abs(remaining))}`}</span>
      </div>
    </div>
  );
}
