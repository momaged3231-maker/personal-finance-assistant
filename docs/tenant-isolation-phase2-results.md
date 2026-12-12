# Sahby — Tenant Isolation Phase 2 Results

> Baseline vs post-fix evidence from a **real local stack**: embedded
> PostgreSQL 19 + PostgREST 16.8 (+ prefix-strip proxy) + the actual Next.js
> app, schema applied verbatim, production-like grant drift simulated for F1.
> Two fresh tenants A/B created through the real `/api/auth` register flow.
> **No production database was touched in Phase 2.** F1's production exposure
> remains open until the owner separately approves the prod grants fix.

## Baseline reproduction (pre-fix)

| Case | Result | Evidence |
|---|---|---|
| App-API A→B attacks (update/delete tx, debt CRUD, goal deposit, account edit/delete, bill update/delete, backup export, assistant history, `userId` body injection, reports reconcile, money 1500→150000) | **ISOLATED** | B data byte-identical after every attack; created rows stamped with session tenant only |
| F1 anon Data-API probe | **REPRODUCED** | `GET /rest/v1/account_balances` with anon key → `200`, 6 rows incl. B's balance (prod-like grants + view without `security_invoker`); tables returned `[]` (RLS deny-all) |
| F4 cross-tenant `update_gam_eya` | **REPRODUCED** | B's debt amount unchanged (scoped write) **but** caller's `settings` gained `gam_eya_meta:<B debt id>` (unscoped read + meta write) |
| F3 lib calls without `userId` | **REPRODUCED** | `deleteTransaction(bTx)` deleted B's row; `updateDebtPayment` rewrote B's `paid_amount`; `createExpense` silently attributed to user 1; `getSettings()` defaulted to user 1 |
| F2 offline cross-user | **REPRODUCED (code-level)** | Cache key had no tenant dimension; queue entries carried no owner; flush replayed under whoever was logged in. Browser shared-device E2E: **NOT TESTED** (no browser automation in this environment) |
| Impersonation legality | **PASS (pre-existing behavior confirmed)** | Admin session can impersonate → sees only target's accounts; `/api/admin` → 403 while impersonating; restored after exit; admin user list contains no password hashes |

## Fixes (one commit each)

| Commit | Finding | Fix |
|---|---|---|
| `e77409c` | F1 | Schema: `account_balances` recreated/altered `WITH (security_invoker = true)`; end-of-file `REVOKE ALL` on tables+sequences from `anon`/`authenticated`; `ALTER DEFAULT PRIVILEGES ... REVOKE ALL` so future objects don't re-grant. |
| `36c2126` | F2 | Offline layer tenant-namespaced: cache key includes active user id (`offlineCacheKeyForUser`); queue entries stamped `ownerUserId` at enqueue; `flushSyncQueue` replays **only** the current user's entries (others preserved, legacy ownerless never flushed); active user tracked from `/api/auth` responses, cleared (marker only) on logout — data preserved per owner. |
| `caaa13e` + `ae4fcb4` | F4 | `updateGamEya` paid-amount read scoped by `user_id`; ownership verified (scoped existence) **before** any meta write — cross-tenant call creates zero settings pollution and leaves victim debt untouched; owner update still works. |
| `3d1356c` | F7 | `advanceRecurringBill(bill, userId)` requires owner id; deactivate/advance writes scoped by `user_id`; `processDailyBills` passes `bill.user_id`. |
| `24c02fa` | F3 | **Comprehensive**: every tenant-owned function in `lib/finance.ts` + `lib/ai.ts` now requires explicit `userId` via `requireTenantUserId()` (throws `RangeError` before any query). All `userId = 1` defaults, `data.userId \|\| 1` fallbacks, optional parameters, and conditional `if (userId)` scoping removed (~45 sites). Admin-target functions and pre-signup lead linkage (`onboarding` optional `userId`) intentionally untouched. |

## Post-fix verification (same staging stack, schema re-applied + F1 lockdown)

- **F1**: anon probes on view/tables/users → **401 `42501` permission denied**; service-role reads/writes and full app flows (register/login/dashboard) unaffected.
- **A/B matrix**: all 13 attacks **ISOLATED** (data unchanged), reports reconcile to the piastres, 1500 EGP → 150,000 stored.
- **F4**: cross-tenant `update_gam_eya` → error, victim amount unchanged, **0 pollution rows**; owner update succeeds.
- **F3**: direct lib calls without `userId` now throw `RangeError: …requires a valid userId (tenant scope)` before any query.
- **Impersonation**: live check — admin list sanitized (no hashes), impersonated session sees only target tenant, admin APIs 403 while impersonating, restored on exit.
- **Unit suite**: **92/92 pass** · `tsc --noEmit` clean · `next build` passes · lint unchanged at pre-existing baseline (36 errors / 58 warnings).

## F2 review blocker found & fixed after first pass (`52769ce`)

Re-review caught that the tenant-namespaced `cacheKey` was also passed to
`enqueue()` as the replay URL (`7:/api/finance?…` is not a fetchable path —
flush would never deliver queued mutations). Fixed by strictly separating
`requestUrl` (real path+query, stored & replayed) from `cacheKey`
(IndexedDB mirror key only) and `ownerUserId` (queue ownership), pinned by a
source regression test. Then proven with a **real-browser E2E** (headless Edge
via CDP, real IndexedDB, stub API server): **10/10 PASS** —
A queues offline (stored `url` is the real `/api/finance?view=debts`, owner A)
→ B's flush sends nothing and preserves the entry → B offline read misses A's
cache → A returns, cache hit works → server-500 flush preserves the entry →
recovery flush POSTs **exactly once** to the real URL with body intact and
dequeues → logout clears only the marker.

Still open under F2-adjacent scope: **lost-response duplicate replay**
(server processed, response lost → retry creates a second record) needs
idempotency keys — measured as a known gap, not implemented in Phase 2.

## Explicitly remaining / NOT TESTED

- **Lost-response offline duplicate replay**: NOT TESTED / not implemented (needs mutation-id idempotency; see above). Browser-level shared-device tenancy itself is now PASS (see F2 addendum).
- **F1 production exposure**: staging proof does not close the live grants/view exposure. Applying the F1 lockdown to the Sahby production DB needs a **separate owner approval** (app traffic uses service_role, so the fix is safe to apply when approved).
- **F5** (AI platform config on a tenant row), **F6** (platform roles + audit log + governed impersonation), **F8** (device-block enforcement), **F9** (`/api/supabase` diagnostics scoping, `ping_live`): Phase 3 backlog, unchanged by Phase 2.
- Misleading `{"success":true}` responses on scoped no-op deletes/updates (data was safe; response semantics catalogued in Phase 1 functional round): still present, cosmetic/API-contract cleanup candidate.

## Verdict

Tenant isolation is now **proven at the app/API layer** (adversarial A/B matrix
green) and **hardened at the lib layer** (fail-closed required scoping), with
the Data-API grant/view hole **fixed in schema and proven closed on staging**.
It is **not** yet certified end-to-end: the production grants fix and the
lost-response offline idempotency remain open items above. No production DB
writes, no merge, no deploy were performed in Phase 2.
