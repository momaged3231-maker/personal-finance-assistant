# Sahby Mobile — Technical Prototype (PR-41)

Independent Capacitor target (Gate 0): bundled local UI + existing
Next.js/Supabase backend over HTTPS Bearer auth. The web app at the repo
root is untouched by this target's build.

## Build (web bundle)
```bash
npm install
npm run build          # tsc + vite -> dist/ (local assets only)
npm run scan:secrets   # Gate 0: no server secrets in dist/
```

## Android (CI or local with JDK 21 + Android SDK)
```bash
npm run build
npx cap sync android
# android/variables.gradle pins minSdk 28 / targetSdk 37 (owner matrix)
./gradlew assembleDebug   # prototype; release (R8) needs signing secrets
```

## Environment
- `VITE_API_BASE_URL` — backend origin (default production Vercel domain).
  Build-time public config only; never put secrets here.
- `google-services.json` (Firebase client config, not a secret) goes in
  `android/app/` when the owner provides the Firebase project — Gate 3.

## Gates (see docs/android-prototype-gates.md)
0. Build isolation + secrets scan · 1. Mobile auth (Keystore vault,
   rotating refresh, per-device revoke) · 4. Financial integrity via the
   existing API (AMBIG 409, idempotency replay) · 2. Encrypted offline
   confirm queue (`src/lib/offlineQueue.ts`) · 3. Native capabilities
   (camera/mic/TTS/FCM — needs device + Firebase).
