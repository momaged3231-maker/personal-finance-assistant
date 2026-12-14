import type { HTMLAttributes } from "react";

// Bento card primitive (see design-system/sahby/MASTER.md). The visual
// contract lives in `.bento-card` (globals.css) driven by --card-* tokens.
type CardTag = "div" | "section" | "header" | "article";

interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: CardTag;
}

export default function Card({ as: Tag = "div", className = "", ...props }: CardProps) {
  return <Tag className={`bento-card ${className}`} {...props} />;
}
