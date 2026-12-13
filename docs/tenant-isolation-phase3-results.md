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

## Phase 3.1 addendum (admin-control hardening)

- **F10 — last-super race** (`55170df`): `admin_set_platform_role` now takes
  `pg_advisory_xact_lock(724001)` before resolving the actor and re-checking
  the super-admin count. Reproduced pre-fix on staging PostgreSQL: 6/6
  concurrent mutually-demoting attempts **both succeeded, leaving 0 super
  admins**. Post-fix: exactly 1 succeeds per attempt, 1 remains, loser denied.
- **F11 — role DTOs** (`2d66fc9`): admin GET no longer ships `SELECT *` rows;
  per-role field allowlists (super: ops fields incl. device/platform role;
  support: contact+status+blocked; billing: subscription fields; readonly:
  aggregates-grade fields, no email/device). Blocked-device list only
  super/support, live visitors + platform settings super only, audit
  super/readonly. Stats remain counts-only for all admin roles. Matrix tests pin this.
- **F12 — subscription validation** (`26e5987`): plan/status allowlists +
  integer grant days (1..3650) + expiry parsing/normalization
  (`free`/`lifetime` → null expiry) enforced at API **and** inside the RPC
  (`INVALID_SUBSCRIPTION_INPUT` → HTTP 400); DB CHECKs remain backstop.
- **F5 completion** (`0a7e03a`): Providers tab now writes **only** via the
  audited `update_system_setting` RPC (one reason prompt per action, legacy
  key auto-migrated once); reads merge `system_settings` over legacy admin-row
  fallback. Read-path fallback retained until legacy values are confirmed migrated.
- **F8 — device blocks** (`c497a1a`): enforced in `requireActiveUser` (every
  protected request) and at email/Google login+register (presented or stored
  device checked, device persisted on success; clients send a stable
  per-browser id). Block/unblock+audit are atomic RPCs — staging SQL proof:
  billing denial leaves no device/audit rows; super block/unblock each write
  device row + audit row together. HTTP-level login-denial E2E: **NOT TESTED**
  (logic + SQL verified; no PostgREST stack round for this item).
- **Legacy admin inventory** (prod read-only): exactly **2** accounts carry
  `is_admin=true` and no `platform_role` column exists in prod yet — both are
  lifetime/active and therefore resolve to `super_admin` under the compat
  mapping. Full identities were reported to the owner privately (not committed);
  explicit role assignment in prod remains a separately-approved operation.

## Closure round (post-review blockers)

- **F12 closed** (`1c0bbef`): active paid plans now require a valid **future**
  expiry at both the API validator and inside the RPC; free/lifetime normalize
  expiry to null, non-active statuses may omit it, and a grant duration
  satisfies it via the caller-derived expiry. Verified live: active monthly
  without expiry → 400, with future expiry → 200, fractional days → 400.
- **F8 completed** (`c497a1a` + `63fc30c`): `isDeviceBlocked` is fail-closed
  (DB error throws → request never passes unchecked); sessions carry a
  device fingerprint issued at login/register (email + Google) and
  `requireActiveUser` enforces presented-`x-device-id` binding plus the
  blocklist (presented or stored device) on every protected request;
  block/unblock run through atomic RPCs. **HTTP E2E on the staging stack: 6/6**
  — blocked-device registration 403 with no account created; bound cookie
  (`id:version:fingerprint`) issued; correct device 200 / wrong device 403 /
  no-header 200 (stored-device fallback); newly blocked device denied next
  request; blocked_devices table dropped → 500 fail-closed (never 200), and
  403 again after restore.
- **Seeded legacy admin neutralized (production, owner-directed)**: the
  original seeded `is_admin` account (whose pre-P0 password was published in
  git history) was rotated to a random unknown scrypt credential, de-admined,
  blocked + suspended, and its `session_version` bumped (existing sessions
  invalidated) — via a guarded update (`id + email + is_admin` predicates,
  RETURNING-verified). Exactly **one** active super admin remains (verified
  post-change). The other legacy admin's password was found stored in
  plaintext (pre-scrypt legacy row); it upgrades to scrypt automatically on
  its next successful login (lazy migration) — owner advised to log in once
  and confirm. Explicit `platform_role` assignment for the remaining admin
  in production remains a separately approved operation (column not yet
  migrated in prod).

## Owner directive addendum — AI configuration is super-admin only

Per owner instruction (customers get a finance product, not platform machinery):

- **Finance settings endpoint**: secret AI keys (`ai_key_*`, `ai_api_key`,
  `openai_key`, `ai_fallbacks`) can no longer be written through the generic
  `update_setting` action by **anyone** (super included — they use the audited
  system-settings RPC); other platform AI keys (provider/model/base URL,
  tone, assistant name/persona) are writable only by super_admin. GET responses
  strip secret keys for all roles and all platform AI keys for non-super
  roles (the customer's own `assistant_memory` notes and financial settings remain).
- **Knowledge base + provider testing**: gated to the `system_setting`
  platform action (super_admin only), down from any-admin.
- **Settings UI**: the المساعد الذكي والمزودين tabs render only for super_admin;
  the customer's personal assistant-memory stays in the Personal tab.
- **Persona actually applied**: name/persona/tone now resolve
  `system_settings` first (legacy admin row fallback) and are injected into
  the assistant system prompt — previously `customPersona`/`ai_tone` were
  computed nowhere (dead settings).

Live staging verification (real app + PostgREST): customer gets 403 on secret/
tone/persona writes, 200 on own memory; customer settings payload contains no
AI keys; support (non-super platform role) equally denied; super writes persona
(200) while secret writes via finance remain 403 and GET strips them even for super.

## Owner directive addendum 2 — AI keys/providers live on the server only

Per owner instruction ("مفاتيح ومزودو AI مش على الموقع دايما على السيرفر"):

- **No secret value reaches any browser, super admin included.** `/api/admin`
  now redacts secret system settings (`ai_key_*`, `ai_api_key`, `openai_key`,
  `ai_fallbacks`, any `*key*/*secret*/*token*/*password*` setting) to
  `[redacted]` for every role and returns presence metadata instead
  (`configuredSettingKeys`, `configuredProviders`, sanitized `fallbackChain`
  without `apiKey` fields). Writing the mask back is rejected (400) so a
  redacted round-trip can never overwrite a stored secret.
- **ProvidersTab holds no key material:** key fields start empty (a typed key
  exists only in session memory until saved, then is cleared); connection
  state derives from server-reported presence; the dead legacy-key browser
  migration is removed.
- **All provider-facing operations execute server-side:** model import moved
  from direct browser→provider calls to `/api/ai/models` (super-only, rate
  limited); provider testing (`/api/ai/test`) resolves the stored platform
  key server-side when no key is typed; the fallback chain is built by new
  audited admin actions (`ai_fallback_upsert`/`ai_fallback_remove`) that
  resolve stored keys themselves — the client never embeds `apiKey`.
- **Runtime chain** (`getProviderChain`) prefers the stored platform key
  (`ai_key_<provider>`) over any legacy embedded key.
- **Audit hygiene:** audit rows are deep-redacted before leaving the server
  (secret snapshots and `apiKey`s inside JSON strings), and the
  `admin_update_system_setting` RPC now treats `ai_fallbacks` as secret so
  new audit rows store `[redacted]` at the source.
- Verification: `npm test` 111/111, `tsc` clean, build passes, lint at
  baseline (36 errors pre-existing). Production smoke after deploy recorded
  on the follow-up PR.

## Remaining (explicit)

- **F1 production exposure**: fix proven on staging; applying the grants/view
  lockdown to the Sahby production DB still needs separate owner approval.
- **Lost-response offline idempotency**: separate financial-integrity item
  (mutation-id dedupe), not implemented in Phase 3.
- **F8** device-block enforcement, **F9** diagnostics-role scoping + `ping_live`
  decision: backlog.
- Providers-tab write-path migration: **done** in Phase 3.1 (see addendum); legacy read fallback retained until values are confirmed migrated.
- Super Admin UI is a single-page control center; per-section routes/metrics
  depth (revenue time-series, usage counters per tenant) are future work.
