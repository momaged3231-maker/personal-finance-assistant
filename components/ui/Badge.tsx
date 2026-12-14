import type { HTMLAttributes } from "react";

// Small status/label chip. Tones map to semantic tokens; className can
// carry legacy dynamic color classes (e.g. ChatBox actionTypeColor).
type Tone = "emerald" | "gold" | "rose" | "slate";

const TONES: Record<Tone, string> = {
  emerald: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  gold: "bg-[var(--badge-gold-bg)] text-[color:var(--color-accent)] border-[var(--color-line)]",
  rose: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  slate: "bg-slate-500/15 text-slate-300 border-slate-500/30",
};

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: Tone;
}

export default function Badge({ tone = "slate", className = "", ...props }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold ${TONES[tone]} ${className}`}
      {...props}
    />
  );
}
