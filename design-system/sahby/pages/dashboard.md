# Page override: Dashboard (`/`)

Inherits `design-system/sahby/MASTER.md` in full.

## Specifics
- Hero: `.bento-card .bento-hero` — editorial kicker «صحبي · متابعتك المالية»,
  greeting title, one-line summary, gold rule, export actions on the left in RTL.
- Layout order inside `.bento-grid`:
  1. Daily summary (bento-wide)
  2. Debts/goals quick links (bento-wide, two-column inner grid)
  3. Account balances (bento-half)
  4. Assistant teaser (bento-half)
  5. Recent transactions (bento-wide)
- Quick Actions bar stays sticky outside the bento grid.
- The child components keep their own Tailwind classes; the global theme layer
  remaps their dark palette to warm surfaces, so no per-component rewrite.
