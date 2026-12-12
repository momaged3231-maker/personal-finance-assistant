# Sahby — Tenant Isolation Phase 3 Results (Platform Roles & Super Admin)

> Built on the Phase 2-proven isolation base. Verified live on an isolated
> staging stack (embedded PostgreSQL 19 + PostgREST + actual Next.js app),
> with seeded super/support/billing/readonly actors and two tenants.
> **No production changes.** PR stays Draft.

## What was built

- **Platform roles** (`users.platform_role`, orthogonal to tenant plans):
  `super_admin` (all), `support_admin` (read/support/block/impersonate),
  `billing_admin` (read/subscriptions), `readonly_admin` (reads + audit).
  Legacy `is_admin=true` resolves to `super_admin`. Enforced server-side per
  action via `requirePlatformAccess()` + re-derived inside Postgres RPCs.
- **Atomic audit**: sensitive mutations run through Postgres RPCs
  (`admin_update_subscription`, `admin_set_blocked`, `admin_reset_password`,
  `admin_set_platform_role`, `admin_update_system_setting`) that perform the
  change **and** insert the `audit_log` row in one transaction, with guard
  rails (reason required, no self role-change, last-super protection,
  secret-value redaction in audit payloads, session bump on block/reset).
- **Governed impersonation**: super/support only, mandatory reason, TTL
  clamped 1–30 min (default 15), expiring `imp:<id>:<expires>` cookie,
  audited start (fail-closed) and end, no admin powers while active.
- **`/super-admin` control center**: server-gated layout, platform overview
  (users/plans/status/new-30d/blocked/live), customer search + subscription
  grants, block/unblock, governed impersonate, password reset, platform-role
  assignment, redacted platform settings with audited saves, audit log view
  (super/readonly). Legacy `/admin` remains functional (reason prompts added).
- **F5 (partial)**: AI provider resolution now reads `system_settings`
  **first**, falling back to the legacy admin-row settings. The Providers tab
  still writes the legacy row (fallback path) — migrating its writes to
  `system_settings` is a tracked follow-up; resolution precedence is fixed.

## Live verification (staging, this branch)

| Check | Result |
|---|---|
| Customer hits `/super-admin` | 307 → `/` (layout gate) |
| Super admin opens `/super-admin` | 200 |
| Readonly: GET admin 200, subscription POST 403 | PASS |
| Billing: subscription update 200 **+ audit row** (`subscription_update`, actor_role=billing_admin, reason recorded); password reset 403 | PASS |
| Support: impersonate without reason 400; with reason+TTL 200, sees only target's accounts, `/api/admin` 403 while impersonating, exit works, `impersonation_start`+`impersonation_end` audited | PASS |
| Any mutation without reason | 400 |
| Super setting own role | 403 (self-change guard, RPC) |
| Super sets role (readonly→support) | 200 + audit row with after-state |
| F5: `getAiProviderConfig` with `system_settings` seeded vs legacy admin-row values | returns **system** values (`openrouter`/`sys-model-1`) — direct lib check PASS |
| Anon Data-API probes (fresh schema) | 401 permission denied (F1) |

Unit suite: **99/99** (incl. platform-role matrix, impersonation format/expiry,
schema guards) · `tsc` clean · build passes · lint at pre-existing baseline.

## Remaining (explicit)

- **F1 production exposure**: fix proven on staging; applying the grants/view
  lockdown to the Sahby production DB still needs separate owner approval.
- **Lost-response offline idempotency**: separate financial-integrity item
  (mutation-id dedupe), not implemented in Phase 3.
- **F8** device-block enforcement, **F9** diagnostics-role scoping + `ping_live`
  decision: backlog.
- Providers-tab write-path migration to `system_settings` (reads already migrated).
- Super Admin UI is a single-page control center; per-section routes/metrics
  depth (revenue time-series, usage counters per tenant) are future work.
