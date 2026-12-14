# Per-tenant commission rules (owner directive, 2026-12-14)

Owner: «قواعد حساب العمولة والنسب التلقائية عاوزه تتخصص عشان كل عميل يظبطها على ماهوه عاوز… وزر في الإعدادات يقفل العمولة والنسب».

## What changed
- **Per-tenant settings** in each customer's own `settings` row:
  - `commission_enabled` — master off switch (default ON for backward compatibility).
  - `commission_mode` — `net_after_shop` (historical: `(gross − shop%) × user%`) or `direct_percent` (`gross × user%`, no shop deduction).
  - `maintenance_shop_cut` / `maintenance_user_cut` — the customer's own percentages (legacy `commission_*` keys still honored).
- `lib/money.ts`: `resolveCommissionRule()` + `applyCommissionRule()` with the same 2-decimal rounding contract as the canonical `calculateCommission`.
- **API** `/api/finance create_income`: honors the resolved rule; when OFF, `grossLabor` is stored as-is with no auto derivation. Old behavior preserved when no keys are set.
- **Income modal**: calculator hidden when OFF (and `grossLabor` not sent); preview uses the exact same rule as the server.
- **Settings UI**: a real `role="switch"` toggle that persists instantly (optimistic with rollback), a formula selector, and percentage fields disabled when OFF.
- Dashboard passes the tenant's own rule to the modal.

## Live verification (disposable local stack: embedded Postgres + PostgREST + real Next app)
| Case | Expected | Result |
|---|---|---|
| Tenant A: net-after-shop 20%/60%, gross 1000 | 480 EGP | PASS |
| Tenant B: direct 60% (with A's 20/60 stored elsewhere), gross 1000 | 600 EGP — no cross-tenant leakage | PASS |
| Tenant C: `commission_enabled=0`, gross 1000 | 1000 EGP as-is, no formula | PASS |
| Tenant D: no keys (defaults 10/50) | 450 EGP | PASS |
| Tenant E: invalid 150% | falls back to 50 → 450 EGP | PASS |
| Tenant C re-enabled 20/60 | 480 EGP | PASS |

`npm test` **124/124**, `tsc` clean, build passes. No schema migration needed — keys live in the existing per-user `settings` table.
