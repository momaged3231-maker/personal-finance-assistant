# GitHub deep research — agent skills & UI infrastructure for Sahby (2026-12-14)

Owner request: «اعمل بحث عميق على github دور هناك على الاسكيلز» — find the
skills/repos on GitHub that can help organize the site/code and restructure
the UI/UX. All numbers below were fetched live from the GitHub API today
(stars/forks are point-in-time, 2026-12-14).

## Method
GitHub repository search API, sorted by stars:
- `agent skills SKILL.md` — 4,132 repos
- `claude code skills design` — 4,903 repos
- `shadcn ui dashboard template` — 199 repos
- `bento grid dashboard react` — 27 repos (niche; no mature library)
- Detail lookups for the 8 most relevant repositories.

## Tier 1 — Agent Skills collections (the "skills" you asked about)

| Repo | ★ | Why it matters for Sahby |
|---|---|---|
| [anthropics/skills](https://github.com/anthropics/skills) | 208,061 | The official public Agent Skills repo / open `SKILL.md` standard. Sahby's own skills should follow this format (frontmatter + instructions). |
| [Nutlope/hallmark](https://github.com/Nutlope/hallmark) | 70,302 | "Anti-AI-slop" design skill for Claude Code/Cursor/Codex. Review its critique rules before Phase-1 component work so new UI doesn't look template-generated. |
| [google-labs-code/stitch-skills](https://github.com/google-labs-code/stitch-skills) | 18,094 | Google Labs' Agent Skills library for the Stitch MCP server (Apache-2.0). Useful reference implementations of the open standard. |
| [bergside/awesome-design-skills](https://github.com/bergside/awesome-design-skills) | 4,054 | Curated index of 67 `DESIGN.md` / `SKILL.md` design skills (Claude Design, Stitch, Codex, Cursor). Best browsing starting point; our `design-system/sahby/MASTER.md` already follows this genre. |
| [oil-oil/oil-ui](https://github.com/oil-oil/oil-ui) | 4,597 | UI design skill: explore distinct directions, compare side-by-side, refine against real screenshots — matches how we've been working (browser screenshots). |
| [plugin87/ux-ui-agent-skills](https://github.com/plugin87/ux-ui-agent-skills) | 3,311 | **Closest fit.** DTCG design tokens, WCAG 2.2 AA→AAA, 2,144 design systems, 26 skills, 52 build-failing gates. Folders: `tokens/`, `accessibility/`, `components/`, `workflows/`, `taste/`. Mine its token format + gates. |
| [Railly/tinte](https://github.com/Railly/tinte) | 639 | Compiles a design system into an agent plugin: emits `SKILL.md` + `tokens.css` and **lints code that bypasses tokens**. Directly applicable to our Phase-1 token layer. |
| [tw93/Waza](https://github.com/tw93/Waza) · [Trystan-SA/product-engineer-skills](https://github.com/Trystan-SA/product-engineer-skills) | 7,735 / 2,079 | Engineering-habit skills; UX budgets + click counting for the happy path — useful for the Phase-3 dashboard metrics. |

## Tier 2 — Code infrastructure (libraries/templates, not skills)

| Repo | ★ | Relevance |
|---|---|---|
| [shadcn-ui/ui](https://github.com/shadcn-ui/ui) | 130,601 (MIT) | Copy-paste accessible components (Radix/Base UI, Tailwind). Sahby already matches its model (own code, themable). Adopt **patterns** for Button/Input/Select/Dialog in Phase 1; hand-roll first to keep the 7-dependency footprint. |
| [Kiranism/next-shadcn-dashboard-starter](https://github.com/Kiranism/next-shadcn-dashboard-starter) | 7,385 (MIT) | Next.js 16 + shadcn + Tailwind v4 dashboard structure (tables/forms/auth). Reference architecture — do not fork wholesale. |
| [tremorlabs/tremor](https://github.com/tremorlabs/tremor) | 3,783 (Apache-2.0) | Dashboard chart/KPI components. Candidate for Phase-3 analytics; custom SVG bullet charts first (bundle discipline). |
| bento-grid repos (27 total) | ≤10 each | No mature bento library exists. Our CSS-grid primitives are the right-sized approach; [fragiola/grid-layout](https://github.com/fragiola/grid-layout) (RTL + a11y headless engine, 1★) is watchlist-only. |

## Concrete adoption plan (feeds Phase 1 of the restructure)

1. **Tokens in DTCG shape** (from plugin87 `tokens/`): three layers —
   primitive → semantic (`--sahby-*`) → component. Keep CSS variables as the
   runtime format; JSON as the authored source if we later generate.
2. **Token-bypass lint** (tinte pattern): a small script/test that fails when
   components hardcode hex colors outside the token layer — prevents the
   "rogue blue bubble" class of bugs we hit this session.
3. **Hallmark critique pass** before building `components/ui/`: run its
   anti-slop checklist against the current dashboard screenshots.
4. **shadcn patterns, hand-rolled**: Button/Input/Select/Dialog specs
   (states, focus rings, disabled) copied as *specs*, implemented in Sahby
   tokens — no new dependencies unless a primitive proves hard to hand-roll.
5. **Format**: keep `design-system/sahby/MASTER.md` aligned with the
   `DESIGN.md` genre indexed by bergside/awesome-design-skills.

## Cautions
- A `SKILL.md` is executable instructions for an agent — review any
  third-party skill before installing it (supply-chain risk). Prefer
  official (anthropics/, google-labs-code/) and MIT/Apache-2.0 sources.
- Stars measure popularity, not fit: the bento niche (27 repos, ≤10★) shows
  our hand-rolled grid is ahead of the public options.
- Pin versions if anything is vendored; re-run the 129-test suite after any
  adoption.

## Bottom line
Sahby doesn't need to import a foreign design system. The highest-value
imports are *processes*: DTCG tokens + token-bypass lint (plugin87/tinte),
the anti-slop critique (hallmark), and shadcn component specs — all layered
onto the Warm Arabic Editorial × Bento identity already shipped.
