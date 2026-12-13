import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function listApiRoutes(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listApiRoutes(full));
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

/**
 * Every API route must declare an authorization gate. `expected` is the
 * marker that must appear in the file; `why` documents intentional exceptions
 * (public-by-design endpoints) so reviewers can challenge them explicitly.
 */
const GATES: Record<string, { marker: string; why: string }> = {
  "app/api/finance/route.ts": { marker: "requireActiveUser(", why: "session+entitlement on every request (context also gates AI settings by role)" },
  "app/api/bills/route.ts": { marker: "requireActiveUserId", why: "session+entitlement" },
  "app/api/assistant/route.ts": { marker: "requireActiveUserId", why: "session+entitlement (+ AI daily cap)" },
  "app/api/assistant/scan/route.ts": { marker: "requireActiveUserId", why: "session+entitlement (+ AI daily cap)" },
  "app/api/personal/route.ts": { marker: "requireActiveUserId", why: "session+entitlement" },
  "app/api/marketing/profile/route.ts": { marker: "requireActiveUserId", why: "session+entitlement" },
  "app/api/push/subscribe/route.ts": { marker: "requireActiveUserId", why: "session+entitlement" },
  "app/api/knowledge/route.ts": { marker: "requirePlatformAccess", why: "super-admin-only knowledge curation (platform setting)" },
  "app/api/admin/route.ts": { marker: "requirePlatformAccess", why: "platform-role-gated user/system management with atomic audit RPCs" },
  "app/api/ai/test/route.ts": { marker: "requirePlatformAccess", why: "super-admin-only provider testing (server-resolved stored keys)" },
  "app/api/ai/models/route.ts": { marker: "requirePlatformAccess", why: "super-admin-only server-side model import (stored keys never reach the browser)" },
  "app/api/supabase/route.ts": { marker: "isCurrentUserAdmin", why: "admin-only diagnostics" },
  "app/api/cron/bills/route.ts": { marker: "isCronAuthorized", why: "Bearer CRON_SECRET, fail-closed" },
  "app/api/auth/google/route.ts": { marker: "auth.getUser(accessToken)", why: "Google token verified server-side via GoTrue" },
  "app/api/auth/route.ts": { marker: "sessionVersionMatches", why: "login/register/forgot are public by design; impersonate+logout enforce admin/versions" },
  // Intentional public endpoints (reviewed):
  "app/api/marketing/leads/route.ts": { marker: "isRateLimited", why: "PUBLIC waitlist by design: rate-limited + honeypot + email-validated, writes only a marketing lead" },
  "app/api/push/vapid/route.ts": { marker: "VAPID_PUBLIC_KEY", why: "PUBLIC by design: returns only the VAPID public key (safe to expose)" },
};

test("every API route on disk has a declared authorization gate", () => {
  const discovered = listApiRoutes(join(root, "app/api")).map((f) =>
    relative(root, f).replaceAll("\\", "/")
  );
  const declared = Object.keys(GATES);

  const undeclared = discovered.filter((r) => !declared.includes(r));
  assert.deepEqual(undeclared, [], "new API route without a declared gate — add it to GATES with a reason");

  const missing = declared.filter((r) => !discovered.includes(r));
  assert.deepEqual(missing, [], "GATES entry for a route that no longer exists");

  for (const [route, gate] of Object.entries(GATES)) {
    assert.equal(existsSync(join(root, route)), true, route);
    const src = readFileSync(join(root, route), "utf8");
    assert.equal(
      src.includes(gate.marker),
      true,
      `${route} lost its gate marker (${gate.marker}) — ${gate.why}`
    );
  }
});

test("no protected route falls back to cookie-presence-only auth", () => {
  const protectedRoutes = [
    "app/api/finance/route.ts",
    "app/api/bills/route.ts",
    "app/api/assistant/route.ts",
    "app/api/assistant/scan/route.ts",
    "app/api/personal/route.ts",
    "app/api/marketing/profile/route.ts",
    "app/api/push/subscribe/route.ts",
  ];
  for (const route of protectedRoutes) {
    const src = readFileSync(join(root, route), "utf8");
    // getActiveUserId is cookie-only identity; using it to authorize data
    // access was the pre-P0.4 hole (blocked/expired users kept working).
    assert.equal(src.includes("getActiveUserId"), false, route);
  }
});
