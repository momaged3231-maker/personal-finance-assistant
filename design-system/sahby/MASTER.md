# Sahby — Design System (Master)

Owner-selected direction: **Modern Bento × Warm Arabic Editorial**.
A calm, trustworthy Arabic-finance product: sand paper, deep-green ink, quiet gold.

## Pattern
Bento-grid dashboard: information is grouped in rounded, bordered cards of
different sizes, with one editorial hero carrying the greeting and actions.
Density is dashboard-grade; spacing rhythm 8/14/20 px.

## Style
Arabic-first editorial typography with a modern bento grid. No neon glassmorphism,
no purple AI gradients. Decorative elements are restrained: a green→gold→green
signature line, thin gold rules, soft elevation.

## Color tokens (`app/globals.css :root`)

| Role | Token | Hex |
|---|---|---|
| Paper / page | `--sahby-paper` | `#F6F1E7` |
| Surface / card | `--sahby-surface` | `#FFFDF8` |
| Raised surface | `--sahby-surface-2` | `#F4ECDD` |
| Ink (headings, body) | `--sahby-ink` | `#123B2E` |
| Ink soft | `--sahby-ink-soft` | `#3B4C43` |
| Muted | `--sahby-muted` | `#62695C` |
| Border | `--sahby-line` | `#DFD4BD` |
| Brand green | `--sahby-green` | `#0E5C43` |
| Brand green light | `--sahby-green-2` | `#147A5A` |
| Accent gold | `--sahby-gold` | `#A9812F` |
| Gold soft | `--sahby-gold-soft` | `#F4E4C1` |
| Danger | `--sahby-danger` | `#A23830` |

Contrast: ink on surface ≈ 12:1, muted on surface ≈ 5.5:1 (WCAG AA body text).

## Typography
- Self-hosted **Alexandria** (already in `public/fonts`, Arabic + Latin subsets).
- Headings: weight 700, letter-spacing -0.025em, line-height 1.35.
- Kicker: 11px bold, gold, with a 22px gold rule before it.
- Numbers: tabular-nums, green ink.

## Effects & utilities
- `.bento-grid` — 12-column grid, 14px gap.
- `.bento-card` — ivory card, warm border, 22px radius, soft green shadow.
- `.bento-hero / .bento-wide / .bento-half / .bento-third` — responsive spans.
- `.editorial-kicker`, `.editorial-title`, `.gold-rule`, `.ink-stat`.
- Legacy dark utility palette (`bg-slate-*`, `text-white`, etc.) is remapped in
  one CSS layer under `body`, so all pages inherit the identity.

## Anti-patterns
- No glassmorphism blur as the primary surface treatment.
- No emoji as structural icons (Lucide only).
- No gold for small body text — accent only (kickers, rules, fills with ivory label).
- No hard-coded per-screen colors; add a token to `:root` instead.

## Accessibility
- Focus rings must stay visible (`focus-visible`).
- All tappable elements keep `cursor-pointer` and hover feedback.
- `prefers-reduced-motion` disables bento transitions.
- Check contrast on both cream surfaces before shipping new components.

See `pages/dashboard.md` for the dashboard-specific override.
