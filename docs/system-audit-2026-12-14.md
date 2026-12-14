# System audit — 2026-12-14 (owner-requested full check + simplification)

Owner request: run every necessary test to confirm the whole system performs
its tasks correctly, find hidden/unneeded filler code, simplify the service,
and propose UI style directions.

## Verification results (this pass)

| Check | Result |
|---|---|
| `npm test` | **117/117 pass** (incl. new voice + simplification regressions) |
| `tsc --noEmit` | clean |
| `tsc --noUnusedLocals/Parameters` | **0 unused** (was 46) |
| `npm run build` | passes |
| `npm run lint` | 40 problems (31 errors / 9 warnings), down from 93 (36/57) — remainder is pre-existing patterns (setState-in-effect, explicit-any, unescaped entities), not introduced here |
| Production live smoke | recorded on the merge PR (login, headers, redirects, console-clean mic click) |

## Feature inventory (what actually exists)

Pages (17 after cleanup): home dashboard, `/day`, `/assistant` (chat + voice + scan), `/debts` (incl. gam3eya), `/goals`, `/bills`, `/analytics`, `/settings`, `/login`, `/signup`, `/reset-password`, `/landing`, `/privacy`, `/terms`, `/offline`, `/google/callback`, `/super-admin`.

APIs (17 routes): auth (+Google), finance, bills, personal, assistant (+scan), admin (platform RPCs), knowledge, ai/test, ai/models, push/subscribe, push/vapid, marketing/profile, marketing/leads, supabase proxy, cron/bills.

Components: all 19 under `components/` are referenced — no orphan components.

## Dead / filler found and removed

1. **46 unused symbols** (`tsc --noUnusedLocals`): unused lucide/type imports across 12 files, dead `pot`/`meta` computations in debts, unused `router` bindings, dead `isProviderFailure` helper + an unused obligations DB fetch in `lib/ai.ts`, `paidAfter`, gamEya import. → **0 remaining.**
2. **Legacy admin panel (`app/admin/page.tsx`, 1,865 lines)** — duplicated `/super-admin` (332 lines). Its only live unique features were the custom subscription editor and blocked-device management; the rest was duplicated UI or **dead actions that no longer exist in the API** (`migrate_to_supabase`, `reset_data`, finance `update_setting` via admin route, legacy `toggle_admin`). Absorbed the two live features into `/super-admin`, deleted the page, `/admin` now redirects (proxy), navbar keeps a single «المنصة» entry.
3. **Settings AI/providers tabs** — provider/persona/knowledge configuration is platform-owned (owner directives). Moved into `/super-admin`: `ProvidersTab` embedded, knowledge curation extracted to `components/KnowledgeManager.tsx`, persona/tone form added. Customer settings keep finance/accounts/categories/personal (incl. their own assistant-memory notes). Settings page shrank 1,181 → ~880 lines; also removed the now-unused `isAdmin`/`isSuperAdmin` flags and their auth fetch.

## Simplification summary (user-visible)

- **One** admin console (`/super-admin`) instead of two; old links (`/admin`) redirect there.
- Customer settings no longer contain technical AI machinery at all.
- Zero unused code under strict TS checks; lint problems nearly halved.

## Known remaining items (deliberately not touched blindly)

- Lint's remaining 31 errors are old patterns (setState-in-effect in load effects, `any` types in a few spots, unescaped entities). Fixing needs careful per-file refactors — scheduled as a separate cleanup pass, not mixed with behavior changes.
- OpenRouter returned insufficient-credits (402) for `openrouter/auto` in live smoke — top up the account or promote `nvidia` to primary in `/super-admin` → Providers.
- Offline lost-response idempotency (pre-launch financial-integrity item from Phase 2) still open.

## UI style directions (owner to choose)

Current look: dark slate glassmorphism + emerald. Options:

1. **Emerald Night (polish current)** — keep dark glass identity, refine spacing/typography/charts. Lowest risk, fastest.
2. **Clean Fintech Light** — white surfaces, teal accents, soft shadows, big readable numbers (STC Pay / Alinma vibe). Best for money readability and older users.
3. **Warm Arabic Editorial** — sand/cream base, deep green + gold accents, Arabic-first typography, calm bank-like feel. Distinctive, trustworthy feel for Egyptian users.
4. **Modern Bento** — dark or light bento-grid dashboard cards, oversized KPIs, mini-charts everywhere. Most "2026 product" feel.

Recommendation: (1) for a quick polish now, or (3) if a recognizable brand identity is the goal.
