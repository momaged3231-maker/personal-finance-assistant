# Sahby — Deep research: skills, code organization & UI/UX restructure (2026-12-14)

Owner request: «بحث عميق جداً على كل الاسكيلز اللي ممكن تساعد في ترتيب وتنظيم
الموقع والكود وتحديث وإعادة هيكلة الواجهة UI-UX».

> Transparency note: the integrated web-search service was unavailable
> (HTTP 402). Web evidence below comes from official Next.js docs fetched
> directly + the local skill databases (ui-ux-pro-max datasets). Nothing
> below relies on unverified snippets.

## 1. Skills inventory — which ones actually help Sahby

| Skill | Verdict | How it helps Sahby | Used |
|---|---|---|---|
| **ui-ux-pro-max** | ✅ Core | Searchable data: 50 styles, palettes, typography, charts, UX rules, stacks (nextjs). Drove the Warm Editorial + Bento choice, contrast rules, touch targets. | Yes — design system + bento/chart searches this session |
| **design** (logo/CIP/icons) | ✅ Core | Logo generation workflow, icon sets, brand deliverables. Supplied the logo brief process; fallback was procedural Pillow when AI generation was unavailable. | Yes — logo/favicon |
| **design-system** | ✅ Core | 3-layer tokens (primitive → semantic → component), component specs/states. Sahby currently has 1 layer (`--sahby-*`); Phase 1 below promotes it to 3 layers. | Partially — tokens exist, formalization pending |
| **brand** | ✅ Core | Voice (Egyptian Arabic), visual identity standards, asset organization/consistency checklist. Sahby's voice is defined implicitly ("يا فندم/باشا"); needs a written guidelines doc. | Partially — logo usage + audit doc |
| **ui-styling** | ⚠️ Partial | shadcn/ui + Tailwind patterns. Sahby is Tailwind v4 (CSS-first) with hand-rolled components; adopting shadcn wholesale is **not** recommended now (rewrite cost), but its accessibility patterns (focus, aria) are worth cherry-picking. | Concepts only |
| **slides** | ❌ Not now | HTML presentations. Irrelevant unless investor decks are needed. | No |
| **banner-design / design (banners)** | ❌ Later | Social/ads creatives. Only if marketing assets are requested. | No |
| **anidoodle / stickman-* / motion-from-reference / logo-animation** | ❌ Irrelevant | Video/animation production. The app is a product UI, not media. | No |
| **supabase / supabase-postgres-best-practices** | ✅ backend | Already applied in prior phases (RLS/grants, RPCs, indexes). Keep for any schema work in the restructure. | Yes (prior) |
| **browser** | ✅ QA | Real Chromium verification (screenshots, console, DOM measurements) — used for logo, bubbles, nav timing. | Yes |

**Conclusion:** the useful stack for Sahby = ui-ux-pro-max + design +
design-system + brand (+ browser for QA, supabase for data). Everything else
is out of scope for this product.

## 2. Codebase structure audit (measured today)

- **109 source files**: app 40, lib 26, components 21, tests 22. Deps: only 7.
- **Hotspots (lines)**: `lib/ai.ts` 2,053 · `lib/finance.ts` 1,265 ·
  `app/debts/page.tsx` 1,203 · `ChatBox.tsx` 923 · `settings` 775 ·
  `landing` 734 · `ProvidersTab` 650 · `BillsManager` 562 · `analytics` 526.
- **Good already**: single-tenant-per-user model, canonical money contract
  (piastres), strict tsc (0 unused), 129 tests, atomic RPCs + audit.
- **Pain points**:
  1. **God files** — `lib/ai.ts` mixes provider resolution, local NLP parser,
     debts/goals/bills/budget intents, LLM prompt and formatting. Any change
     risks everything (this session proved it: multi-request, categorization).
  2. **God pages** — debts/settings/chat each own data fetching + forms +
     modals + rendering in one file; logic can't be reused or tested alone.
  3. **Fetch-per-page pattern** — every page fetches on mount (spinner), only
     dashboard/day now cached. Inconsistent loading UX per page.
  4. **Theme layer is a remap hack** — `[class*="bg-slate-900"]` overrides are
     clever but fragile (new dark classes silently escape; contrast bugs like
     the blue bubbles needed DOM hunting). Needs real semantic tokens.
  5. **No component library** — buttons/cards/inputs re-implemented per page
     with slightly different padding/radius/focus styles.

## 3. UI/UX findings (from skill databases + Next.js official docs)

- **Bento Box Grid** (active style): modular cards, varied spans
  (1×1/2×1/2×2), 16–24px radius, subtle shadows, hover scale 1.02, neutral
  base + one brand accent. Sahby matches the pattern; refinement = vary spans
  by importance (hero KPI 2×2), consistent 14–16px gaps.
- **Finance dashboards**: KPI cards + bullet charts (performance vs target)
  beat gauges when ≥3 KPIs; label ranges with text (color is supplementary).
  Sahby analytics should add bullet-style budget bars with target markers.
- **Navigation speed** (Next.js docs, fetched today): dynamic routes without
  `loading.tsx` block on the server; with it they **partially prefetch**
  (shared layout + skeleton) and navigate instantly. Hydration delay also
  blocks prefetching on first load — keep client bundles small / move logic
  server-side. `useLinkStatus` gives immediate pending feedback on slow links.
  → Sahby already added root `loading.tsx`; next step = per-route skeletons
  matching final layout (perceived-speed win) + cache extension to
  debts/goals/bills/analytics (same pattern as dashboard/day).
- **Accessibility rules that bit us**: touch targets ≥44px (mobile nav fix),
  text contrast ≥4.5:1 (bubble fix), focus visible, reduced-motion respected.
  Arabic RTL: mirroring is automatic with `dir=rtl`, but icons/arrows and
  swipe direction must be reasoned in RTL (done in swipe nav).

## 4. Restructure plan (phased, risk-ordered)

### Phase 1 — UI foundation (high impact, low risk) — NEXT
1. Promote tokens to 3 layers in `globals.css`:
   primitive (`--sahby-green-500`…) → semantic (`--color-surface`, `--color-ink`,
   `--color-accent`) → component (`--btn-primary-bg`…). Keep `--sahby-*` as the
   semantic layer; deprecate raw `bg-slate-*` in new code.
2. Extract 5 core components into `components/ui/`: `Button`, `Card` (bento),
   `Input`, `Select`, `Badge` — with the specs from design-system skill
   (default/hover/active/disabled). Migrate dashboard + settings first.
3. Per-route `loading.tsx` skeletons matching each page's real layout.
4. Extend client-cache to debts/goals/bills/analytics fetches (same
   stale-while-revalidate helper; spinner only on first visit).

### Phase 2 — Code organization (medium risk)
1. Split `lib/ai.ts` by concern: `lib/ai/providers.ts` (config/chain),
   `lib/ai/local-parser.ts` (Egyptian intents), `lib/ai/prompts.ts`,
   keep `lib/ai.ts` as the public facade re-exporting the same API.
2. Split god-pages: extract data hooks (`useDebts`, `useGoals`…) and modals
   out of `app/debts/page.tsx` / `ChatBox.tsx` (chat: message list, action
   card, composer as separate components).
3. Feature-folder convention for new work: `components/<feature>/` already
   partially true — extend to `lib/<feature>/` services over raw finance fns.

### Phase 3 — UI evolution (product risk, owner-paced)
1. Dashboard v2: hero KPI (available money) as 2×2 bento tile + bullet budget
   bars + sparkline of last 14 days (custom SVG, no new dep).
2. Analytics: bullet charts per budget category with target markers.
3. Brand guidelines doc (`docs/brand-guidelines.md`) locking voice
   (Egyptian Arabic), logo usage and asset naming — synced with tokens.
4. Dark-mode variant of the warm theme **only if** owner asks (tokens make
   this a mapping change, not a rewrite).

## 5. What NOT to do
- No wholesale shadcn/ui migration (rewrite cost >> benefit at this size).
- No new state/chart/animation libraries without a measured need (7 deps is a feature).
- No big-bang rewrites: every phase lands independently behind the existing
  test suite (129 tests must stay green).

## Recommendation
Execute **Phase 1** next (tokens + core components + route skeletons + cache
extension), then Phase 2 file splits. Phase 3 items are owner-paced product
choices.
