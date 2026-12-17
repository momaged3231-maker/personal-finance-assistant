# Sahby Android — Technical Prototype Gates (PR-41)

Owner-approved direction (2026-12-16): Capacitor + **local bundled UI** +
existing Next.js backend. `server.url` remote loading is rejected for
production. This prototype lives on a feature branch only: **nothing is
merged, deployed, or migrated to production** until a separate approval.

## Gate 0 — Mobile build isolation · ✅ PASS (local evidence)

- Independent target at `apps/mobile/` (Vite + React 19 + Capacitor 9.2).
  The web app at the repo root is untouched; root `tsconfig` and ESLint
  exclude `apps/mobile/**` so neither toolchain leaks into the other.
- `npm run build` produces a fully local bundle (`dist/index.html` +
  assets, ~242 kB JS / 76 kB gz) with relative paths (`base: "./"`).
- `npx cap add android` + `cap sync android`: 6 plugins registered
  (app, camera, push-notifications, speech-recognition, text-to-speech,
  secure-storage). `android/variables.gradle` pins **minSdk 28**,
  compile/target SDK 37 (template defaults verified).
- `npm run scan:secrets` over `dist/`: **PASS** — no service-role keys,
  signing secrets, API keys, JWTs, or private-key material in the bundle.
- Central `API_BASE_URL` (`src/lib/config.ts`, `VITE_API_BASE_URL`
  override). Relative `/api/...` calls never occur in the mobile build.
- APK assembly runs in GitHub Actions (`.github/workflows/mobile-prototype.yml`,
  JDK 21 — Capacitor 9 compiles with `--release 21`, verified in CI — +
  Android SDK) because the dev machine has no Android SDK. CI currently
  installs API 36 (the newest installable platform in runner repos;
  android-37 is not published there yet, checked stable + canary) and
  retargets only its ephemeral `variables.gradle` copy (incl. AndroidX
  core 1.19.1 → 1.16.0, since 1.19.x requires compileSdk ≥ 37); the
  committed file stays at compile/target 37 per the owner matrix.
- **CI evidence (2026-12-16):** run `49837862471` **success** — bundle
  build ✓, secrets scan ✓, `cap sync` ✓ (6 plugins), `assembleDebug` ✓,
  artifact `sahby-mobile-prototype-apk` uploaded. Downloaded APK
  (22.6 MB) inspected: `classes*.dex`, `AndroidManifest.xml`, and the
  bundled local UI under `assets/public/` (index.html + offline.html)
  are all present. Debug build only — Release/R8 needs owner signing
  secrets at the release gate.
  Debug APK only at this stage; Release/R8 needs owner signing secrets.

## Gate 1 — Mobile authentication · 🟡 CODE+UNIT PASS, live proof pending isolated env

Implemented (branch only, not deployed):
- Unified server auth: `requireActiveUser` accepts web cookie first, then
  mobile Bearer (same session_version, device-block, and standing checks
  on every request — `lib/auth.ts`). Web behavior unchanged.
- `POST /api/auth` actions `mobile_login` / `mobile_refresh` /
  `mobile_logout`: same password verification and device checks as web
  login; **no cookie is set** for mobile login.
- Access token: HMAC-signed, 15-min TTL, memory-only on the client.
  Refresh token: opaque, **SHA-256 hash only** stored server-side
  (`mobile_sessions` table in `supabase_schema.sql` — migration file
  only, NOT applied to production). Single-use rotation; presenting a
  rotated token revokes the whole family; per-device logout revokes one
  row; a `session_version` bump (password change) kills refresh too.
- Client vault (`apps/mobile/src/lib/vault.ts`): refresh token +
  queue-encryption key in Keystore-backed secure storage on native;
  memory-only fallback in browser preview. Password never persisted.
- CORS: exact Capacitor origins only (`https://localhost`,
  `http://localhost`, `capacitor://localhost`), preflight handled in
  `proxy.ts`; credentials omitted (Bearer, not cookies, cross-origin).

Unit evidence: `tests/mobile-auth.test.ts` (payload roundtrip/expiry/
tamper, rotation decisions incl. reuse, cookie-priority wiring).

Pending for full PASS: apply migration + create the isolated test user
in a **separate Supabase environment** (owner provision), then prove on
device: login → restart persistence → password-change invalidation.
`google-services.json` is not needed for this gate.

## Gate 4 — Financial integrity · 🟢 PASS by existing server proofs + code path

- Mobile confirmations call the **same** `POST /api/assistant`
  `confirmAction` endpoint — same AMBIG 409 gate, same payload
  fingerprint check, same user-scoped idempotency dedupe (proven live
  in PR #34/#36/#37). No financial logic exists in the mobile target.
- Unit evidence: `tests/mobile-offline-queue.test.ts` lost-response
  simulation (server processes, response lost, replay dedupes to exactly
  one ledger write) and 409 stop behavior.
- Live isolated-tenant execution remains pending the Gate 1 environment.

## Gate 2 — Offline confirmations · 🟡 IMPLEMENTED+UNIT, device proof pending

Finding confirmed in code: `/api/assistant` was never in the web offline
layer's `DATA_APIS`, and the web queue replay sent no Authorization.
Mobile queue (`apps/mobile/src/lib/offlineQueue.ts`) therefore implements
the required narrow scope:
- Only `confirmAction` payloads queue (never plain chat messages).
- AES-GCM encrypted at rest (ciphertext-only storage proven by test);
  key material from the vault (Keystore-backed on native).
- Same `idempotencyKey` retained across retries; sync fetches a fresh
  access token first (Bearer + `x-device-id` via `api.ts`).
- FIFO stop-on-first-failure; server rejections (409) stop and surface.
- Bundled local `offline.html` ships inside the APK assets.

Pending: airplane-mode run on a real device/emulator APK (queue → kill
app → relaunch → sync → exactly-once on the server).

## Gate 3 — Native capabilities · 🔴 BLOCKED on owner inputs (scaffolding done)

- Plugin wiring + capability probes are in the prototype UI (camera
  scan, speech recognition availability/start, Arabic TTS speak, push
  permission request) — every failure renders a visible status.
- **Needs from owner:** Firebase project → `google-services.json` in
  `android/app/` (client config) + FCM server credentials added to
  Vercel env by the owner (never via chat/repo). Push on Android 13+
  requires the runtime-permission flow already stubbed in `probePush`.
- **Needs a real Android 9 (API 28) device** — or Firebase Test Lab
  after checking current device availability (some API 28 devices were
  retired in late 2026). CI emulator checks (API 35/37) do not replace
  the API 28 WebView-provider (Chrome) verification.
- Release (R8) build test needs the Play signing keystore in CI secrets.

## PR-42 hardening (owner review blockers fixed)

1. **Atomic rotation** — `rotate_mobile_session` RPC: one transaction,
   `FOR UPDATE` row lock, successor insert + predecessor revoke, plus
   in-RPC device-match and `session_version` checks; reuse revokes the
   family atomically. Client refresh is single-flight
   (`apps/mobile/src/lib/session.ts`). Concurrent-refresh proof is a
   live case in `prototype-live-test.mjs`.
2. **Device binding is mandatory for Bearer** — `requireActiveUser`
   refuses Bearer requests without `x-device-id`; login/refresh reject
   header≠body device (403); refresh rejects device mismatch in the RPC
   (`device_mismatch`, no minting).
3. **Queue tenant isolation** — every pending confirm carries
   `ownerUserId`; enqueue fails closed without one; sync decrypts/sends
   only the current owner's entries and preserves everyone else's
   untouched. Mandatory A→logout→B scenario covered by unit test
   (zero sends under B) and pending device proof.
4. **Fail-closed vault** — secure-storage plugin is now a static import
   (Vite bundles it provably) and native vault creation runs a real
   set/get/remove probe; failure throws and blocks login instead of
   degrading to memory storage. Access token stays memory-only.
5. **SDK probe correction** — CI now probes `platforms;android-37`
   alone (separate from build-tools): still not installable in runner
   repos (stable+canary, 2026-12-16), so CI falls back to API 36 +
   AndroidX core 1.16.0 in its ephemeral copy only. Committed matrix
   stays compile/target 37.

### Isolated environment (owner action, then live re-run)

Supabase branching needs the Pro plan (verified: `PaymentRequiredException`
on this org), and the Sahby MCP has no `create_project` — so the
isolated project is created by the owner in the dashboard
("sahby-android-prototype", free tier), credentials go into the local
gitignored `apps/mobile/.env.prototype.local`, then:

```bash
node apps/mobile/setup-prototype-env.mjs        # applies prototype-schema.sql (isolated only; refuses prod ref)
# start web dev server with that env exported (SUPABASE_URL etc. + COOKIE_SIGNING_SECRET from the same file)
node apps/mobile/prototype-live-test.mjs        # Gate 1 + Gate 4 live assertions, PASS/FAIL per check
```

## Constraints honored

No web-auth behavior change · no accounting/amount/posting changes ·
no Vercel production config changes · no production migration applied ·
no execution against the real financial account · no merge/deploy from
this branch without separate owner approval.

## Verification (this branch)

`npm test` 188/188 · `tsc --noUnusedLocals` clean · eslint 0 errors ·
token lint clean · web build passes · mobile `npm run build` + secrets
scan pass · `cap sync android` clean (6 plugins).
