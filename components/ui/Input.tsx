import type { InputHTMLAttributes } from "react";

// Warm text input: ivory surface, sand border, gold focus ring, 44px target.
interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
}

export default function Input({ label, id, className = "", ...props }: InputProps) {
  const inputId = id;
  const field = (
    <input
      id={inputId}
      className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[var(--input-bg)] border border-[var(--input-border)] text-[color:var(--input-fg)] text-sm placeholder:text-(--color-muted) focus:outline-none focus:border-[var(--color-accent)] focus:ring-2 focus:ring-[var(--color-accent)]/30 disabled:opacity-50 ${className}`}
      {...props}
    />
  );
  if (!label) return field;
  return (
    <label className="block" htmlFor={inputId}>
      <span className="block text-xs font-bold text-slate-300 mb-1.5">{label}</span>
      {field}
    </label>
  );
}
