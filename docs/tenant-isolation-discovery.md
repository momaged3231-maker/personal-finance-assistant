# Sahby — Tenant Isolation Discovery (Phase 1)

> Scope: inventory and isolation audit **before** any Super Admin implementation.
> Sources: production database metadata (read-only queries against the Sahby
> Supabase project `twnmgfdkpkolgsriaili`, 2026-12-12) + full codebase scan of
> `main` (merge `bbbba25`) — every `.from(...)` query site in `lib/` and
> `app/api/`, all API routes, cron, push, AI/OCR, offline layer.
> No production data was modified for this report.

## 1. Tenant model verdict

**Sahby is a User-Tenant system**: one row in `public.users` = one tenant, and
every tenant-owned record carries `user_id BIGINT → users.id`.
There is **no** organization/workspace concept anywhere (no tenants/orgs tables,
no memberships, no shared accounts). Multi-user households/teams are not
representable today — a "shared" account means sharing one login.

Identity is **custom**, not Supabase Auth: credentials live in `public.users`
(scrypt hashes), sessions are HMAC-signed cookies (`userId:sessionVersion`,
30-day max-age). Supabase Auth is touched only to verify Google ID tokens
(`client.auth.getUser(accessToken)`); all data access uses the **service_role**
key server-side, which bypasses RLS entirely.

Consequence: **isolation is enforced in application code only** — session
identity (`requireActiveUserId`) + `user_id` filters on every query. The
database provides no tenant boundary today (see §2). That is workable for
individuals, but it means one missed filter anywhere = cross-tenant leak, and
it must be covered by tests (Phase 2) plus a DB-level backstop (grants fix).

## 2. Database layer (production-verified)

| Fact | Evidence |
|---|---|
| RLS enabled on all 19 tables | `pg_class.relrowsecurity = true` everywhere, `relforcerowsecurity = false` |
| Policies | **Zero** policies in `public` (`pg_policies` empty) → RLS deny-all for `anon`/`authenticated` today |
| Table grants (drift!) | `anon`: SELECT on 20 objects; `authenticated`: 105 grants (INSERT/UPDATE/DELETE/TRUNCATE…) — despite `supabase_schema.sql` revoking all of these |
| View `account_balances` | Owner `postgres`, **no `security_invoker`**, `anon` has SELECT → via the Data API with the public publishable key, **all account balances of all users are readable** (view executes as owner, underlying RLS does not apply to superuser-owner reads) |
| Storage | 0 buckets; **no Storage surface at all** |
| Functions in `public` | none |
| Realtime | no usage in code; no channels/publications in app layer |

Classification of the 19 tables + 1 view:

- **Tenant-owned (`user_id` FK → `users`, app-filtered)**: `accounts`,
  `categories`, `transactions`, `settings`, `debts`, `savings_goals`,
  `category_budgets`, `recurring_bills`, `ai_messages`, `ai_memory_summaries`,
  `subscription_requests`, `user_marketing_profiles` (PK = `user_id`).
- **Platform-global (by design)**: `system_settings` (platform config),
  `knowledge_docs`/`knowledge_chunks` (admin-curated RAG corpus, read into
  every user's assistant context), `blocked_devices`, `live_visitors`
  (telemetry), `marketing_leads` (pre-signup, keyed by email).
- **Identity**: `users` itself.
- **Derived**: `account_balances` (view over `accounts`+`transactions`).

## 3. Code layer inventory

- **API routes**: 16 (`app/api/**/route.ts`). Every route is gated:
  data routes via `requireActiveUserId()` (session version + blocked/expiry),
  admin routes via `isCurrentUserAdmin()` (now also standing-enforced),
  cron via Bearer `CRON_SECRET`, Google via server-verified token.
  Intentional public endpoints: waitlist `marketing/leads` (rate-limited,
  honeypot) and `push/vapid` (public key only). Guarded by
  `tests/api-auth-coverage.test.ts`.
- **Server Actions**: none (`"use server"` nowhere). All mutations go
  through route handlers → `lib/*` with the **session-derived** `userId`.
  **No route reads `user_id`/`userId` from body/query** (grep-verified):
  entity ids come from the client, ownership always from the session.
- **Query scoping**: the overwhelming majority of owned-table queries filter
  `.eq("user_id", userId)` (or stamp `user_id` on insert from the session).
  Scan false-positives (insert objects containing `user_id`, conditional
  `if (userId) query.eq(...)` chains) were hand-verified site by site.
- **Push**: one subscription per user stored in their own `settings` row;
  cron sends per-tenant. Sound, except single-device overwrite (functional note).
- **AI/OCR**: chat history, memory summaries/notes, habits — all per-user
  `settings`/`ai_messages` rows. Receipt scan is transient (base64 in, nothing
  persisted). **Knowledge base is global by design** (admin-curated).
  Platform AI provider config is read from the **first admin's tenant settings
  row** (`lib/ai.ts` `getAiProviderConfig`: `is_admin = true LIMIT 1`,
  unordered) — platform config coupled to a tenant row (see F5).
- **Offline**: IndexedDB mirror + mutation queue in the browser. **Not
  namespaced by user and never cleared on logout** (see F2).
- **Exports/reports**: backup/WhatsApp/analytics all derive from
  `getActiveUserId`-scoped lib calls. Sound.

## 4. Findings (severity-ordered)

### F1 — HIGH · Data-API exposure in production grants + view
`anon` SELECT grants on all tables (incl. `users.password`, `settings` AI keys)
and full `authenticated` DML grants exist in prod despite the schema file
revoking them; today RLS-with-no-policies still returns zero rows to those
roles, so this is **brittle, not currently exploitable through tables**.
The exception is **`account_balances`**: no `security_invoker`, owner
`postgres`, `anon` SELECT granted → the browser publishable key can read
every user's account balances via `/rest/v1/account_balances` **now**.
Fix (Phase 2, DB-only, app uses service_role so unaffected): revoke all
`anon`/`authenticated` table+view grants; recreate view
`WITH (security_invoker = true)` (defense in depth); re-verify with anon-key probes.

### F2 — HIGH · Offline mirror/queue cross-user on shared browsers
IndexedDB (`apiCache`, `syncQueue`) is keyed by URL only — no user namespace,
never cleared on logout/login-switch. On a shared device: (a) offline reads
can serve the previous user's cached finance data to the next logged-in user;
(b) queued mutations replay under **whoever is logged in when connectivity
returns**, creating records under the wrong tenant.

### F3 — MEDIUM · Fail-open scoping signatures in lib
Several lib mutations accept `userId?` and scope only `if (userId)`
(`updateDebtPayment`, `updateDebt`, `deleteTransaction`, `updateTransaction`,
`depositToSavingsGoal`, deletes…). Every current caller passes the session
user (verified), so this is latent, not live — but the signature invites a
future unscoped call. Phase 2: make `userId` required in all owned-table
mutations and throw if absent.

### F4 — MEDIUM · Unscoped read inside `updateGamEya`
`lib/finance.ts:1027` reads `paid_amount` by debt `id` with **no `user_id`
filter** (writes afterwards are scoped, so impact is an internal cross-tenant
read influencing rescale logic, not a direct leak). Fix: add the scope.

### F5 — MEDIUM · Platform AI config lives on a tenant row
`getAiProviderConfig` picks an arbitrary first admin (unordered `LIMIT 1`)
and reads provider keys/fallbacks from *that user's* `settings`. Multiple
admins → nondeterministic config; demoting/deleting that admin breaks AI for
everyone. Phase 3: move platform config to `system_settings` (encrypted at
rest is a further step), keys never returned in full to browsers.

### F6 — MEDIUM · Admin powers: no roles, no audit, unscoped impersonation
A single boolean `is_admin` gates everything; **no audit log exists** for any
admin action (subscription changes, blocks, resets, impersonation start/end);
impersonation has no reason, no expiry, and no record — though it correctly
denies admin powers while active. Phase 3 addresses roles + audit + governed
impersonation (reason + TTL + banner already partially present).

### F7 — LOW · Internal unscoped update in bill advancement
`advanceRecurringBill` updates/selects by bill `id` only. Its only caller
(`processDailyBills`) fetches bills scoped per user, so this is internal-only
today; scope it anyway in Phase 2 for consistency.

### F8 — LOW · Device blocking is recorded but never enforced
`blocked_devices` is written by admin actions, but no auth path consults it
(only `users.is_blocked` is enforced). Either enforce it or drop the claim in UI.

### F9 — INFO · Dead/odd paths
`ping_live` admin action has no caller (live-visitor tracking is effectively
admin-only/dead for regular traffic); `/api/supabase` diagnostics returns a
sample of **all tenants' accounts** (admin-gated, intentional, but worth
knowing); `getAdminUsers` is sanitized at the route (passwords stripped).

## 5. What "isolated" means today — verdict

- **Through the app's own APIs: not yet certified.** Current route flows
  appear session-scoped based on code inspection, but tenant isolation is
  not certified until adversarial A/B integration tests pass (Phase 2).
- **At the database/Data-API layer: NOT isolated.** F1 must be fixed before
  claiming tenant isolation; F2 breaks it on shared browsers.
- **Admin plane: powerful but unaudited and undifferentiated** (single
  `is_admin` boolean, no log) — Phase 3.

## 6. Phase 2 — Isolation tests (planned, A/B matrix)

Two fresh tenants A/B against a staging stack (real PostgREST + app):
for each resource (accounts, transactions, debts/gam'eya, goals, budgets,
bills, settings incl. AI keys, AI history/memory, push subscription, backup
export, reports, offline queue): A attempts read/update/delete of B's ids,
ids swapped in body/query, direct API calls, anon-key Data-API probes
(incl. `account_balances`), shared-browser offline switch A→B, and
impersonation legality checks. Pass = server-side denial (403/404/empty),
never data returned. Plus lib-level unit tests for required-scoping (F3/F4).

## 7. Phase 3 — Super Admin architecture (proposal, not yet built)

- **Platform roles** on the identity row, independent of tenant data:
  `platform_role ∈ {super_admin, support_admin, billing_admin, readonly_admin, null}`
  evaluated server-side per action (`evaluateAdminAccess` extended by role).
  Tenant subscription plan remains orthogonal (a paying customer is never admin).
- **`audit_log`**: `id, actor_user_id, actor_role, action, target_table,
  target_id, target_user_id, reason, before_json, after_json, ip, created_at`
  — written in the same transaction as sensitive admin mutations
  (subscription change, block/unblock, password reset, role change,
  impersonation start/end, settings/platform-config change).
- **`/super-admin`** control center (separate surface, platform-role gated):
  Overview · Customers · Subscriptions · Payments (manual transfers review;
  no gateway claimed) · Usage (AI/OCR/push/storage counters) · Support ·
  Platform Settings (keys server-only, masked in UI) · Audit Log · Admins.
- **Impersonation v2**: mandatory reason, TTL (≤ 30 min), banner (already
  present), no admin powers while active (already enforced), start/end audited.
- **Tenant evolution**: stay User-Tenant now; the `user_id` FK design admits a
  later `tenant_id` introduction (workspace = tenant row owning many users)
  without breaking isolation queries, if ever needed.

## 8. Constraints honored in this phase

No production writes (metadata reads only), no code changes, no deploy/merge.
Phase 2 (tests + DB grants fix + F2/F3/F4 fixes) starts only after this
report's review.
