# Sahby — Brand Guidelines

Source of truth for identity, voice and assets. Visual tokens live in
`design-system/sahby/tokens.json` (DTCG) and `app/globals.css`;
page overrides in `design-system/sahby/pages/`.

## Voice
- Egyptian Arabic, warm and competent — a trusted companion («صحبي»), never a bank form.
- Assistant persona is platform-owned: name/tone/instructions are configured
  by the Super Admin only (see `lib/ai/prompts.ts`); customers keep only their
  personal memory notes.
- Money copy is exact: amounts are recorded exactly as entered; dates show
  both the event day and the recording time. Never round silently.
- Never claim bank linking, card access or OTP handling — the product stores
  no bank credentials (mirrors the landing promises).

## Visual identity
- Direction: **Warm Arabic Editorial × Modern Bento**.
- Palette: sand paper `#F6F1E7`, ivory surfaces `#FFFDF8`, deep-green ink
  `#123B2E`, brand green `#0E5C43`, quiet gold `#A9812F`, warm line `#DFD4BD`.
  Gold is an accent (rules, coins, focus) — never small body text.
- Typography: self-hosted Alexandria (Arabic + Latin). Headings 700,
  letter-spacing −0.025em; numbers tabular.
- Shape: bento cards 22px radius, 14px grid gaps, soft green-tinted shadows.
- Motion: 100–180ms entrances; `prefers-reduced-motion` disables animation.

## Logo usage
- Files: `public/logo.svg` (master), `public/icon-512.png`,
  `public/icon-maskable-512.png`, `public/apple-touch-icon.png`, `favicon.ico`.
- Regenerate with `python scripts/export-logo.py` — never hand-edit exports.
- Clear space: at least the coin diameter on all sides. Minimum size: 24px digital.
- Do not recolor, rotate, stretch, add shadows/gradients, or place on busy photos.
- Approved backgrounds: deep green `#0E5C43` tile, or ivory `#FFFDF8` (maskable).

## Asset naming
- Icons: `icon-<size>.png`, `favicon-<size>.png`, `apple-touch-icon.png`.
- Tokens are the only color source: components use `--color-*` / `--btn-*`
  variables or `components/ui/*` primitives. `npm run check:tokens` fails the
  build on raw hex outside the token layer.
- New assets go in `public/`; generated variants must be reproducible by a
  checked-in script.

## Consistency checklist (before shipping UI)
- [ ] Contrast ≥ 4.5:1 for body text on its surface.
- [ ] Touch targets ≥ 44px; focus ring visible.
- [ ] RTL checked (arrows, swipe direction, bar fill direction).
- [ ] Dark legacy classes (`bg-slate-*`) still remap correctly — prefer tokens in new code.
- [ ] `npm run check:tokens` clean; `npm test` green.
