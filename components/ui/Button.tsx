import type { ButtonHTMLAttributes } from "react";

// Core button (Warm Arabic Editorial specs): brand green / gold / warm
// secondary / ghost. 44px minimum touch height on md+, visible gold focus.
type Variant = "primary" | "gold" | "secondary" | "ghost";
type Size = "sm" | "md" | "lg";

const VARIANTS: Record<Variant, string> = {
  primary:
    "bg-[var(--btn-primary-bg)] text-[color:var(--btn-primary-fg)] border border-transparent hover:bg-[var(--btn-primary-hover)] shadow-md shadow-emerald-900/10",
  gold:
    "bg-[var(--btn-gold-bg)] text-white border border-transparent hover:brightness-105 shadow-md shadow-amber-900/10",
  secondary:
    "bg-[var(--btn-secondary-bg)] text-[color:var(--color-ink)] border border-[var(--color-line)] hover:border-[var(--color-accent)]",
  ghost:
    "bg-transparent text-[color:var(--color-ink-soft)] border border-transparent hover:bg-[var(--color-surface-raised)]",
};

const SIZES: Record<Size, string> = {
  sm: "px-3 py-1.5 text-xs min-h-[36px] rounded-xl",
  md: "px-4 py-2.5 text-sm min-h-[44px] rounded-xl",
  lg: "px-5 py-3 text-base min-h-[48px] rounded-2xl",
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

export default function Button({
  variant = "primary",
  size = "md",
  className = "",
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-2 font-bold transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-paper)] disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none active:scale-[0.98] ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      {...props}
    />
  );
}
