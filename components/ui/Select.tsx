import type { SelectHTMLAttributes } from "react";

// Warm native select matching Input specs (44px target, gold focus).
interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
}

export default function Select({ label, id, className = "", children, ...props }: SelectProps) {
  const select = (
    <select
      id={id}
      className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[var(--input-bg)] border border-[var(--input-border)] text-[color:var(--input-fg)] text-sm font-bold focus:outline-none focus:border-[var(--color-accent)] focus:ring-2 focus:ring-[var(--color-accent)]/30 disabled:opacity-50 cursor-pointer ${className}`}
      {...props}
    >
      {children}
    </select>
  );
  if (!label) return select;
  return (
    <label className="block" htmlFor={id}>
      <span className="block text-xs font-bold text-slate-300 mb-1.5">{label}</span>
      {select}
    </label>
  );
}
