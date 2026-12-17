import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Live Gate 1 + Gate 4 acceptance against a LOCAL dev server backed by
// the ISOLATED prototype Supabase project. Refuses to run if the env
// file points at production. Never run against production.
//
// Setup: node setup-prototype-env.mjs, then start the web dev server
// with the prototype env, then: node prototype-live-test.mjs

const here = dirname(fileURLToPath(import.meta.url));
const PROD_REF = "twnmgfdkpkolgsriaili";
function loadEnvFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([^#=\s]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}
const fileEnv = loadEnvFile(join(here, ".env.prototype.local"));
const env = { ...fileEnv, ...process.env };
if ((env.SUPABASE_URL || "").includes(PROD_REF)) {
  console.error("REFUSED: .env.prototype.local points at PRODUCTION. Aborting.");
  process.exit(1);
}
const BASE = (env.PROTOTYPE_BASE_URL || "http://localhost:3100").replace(/\/+$/, "");
const SERVICE_KEY = env.SUPABASE_SERVICE_ROLE_KEY || "";
const SB_URL = (env.SUPABASE_URL || "").replace(/\/+$/, "");

let failures = 0;
function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
  if (!cond) failures += 1;
}

async function call(path, { method = "GET", token, deviceId, body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (deviceId != null) headers["x-device-id"] = deviceId;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

const stamp = Date.now();
const DEVICE_A = `proto-device-a-${stamp}`;
const DEVICE_B = `proto-device-b-${stamp}`;
const PASS = "Proto!Gate-2026-x9";
const emailA = `proto-a-${stamp}@sahby.test`;
const emailB = `proto-b-${stamp}@sahby.test`;

// --- Register test tenants (isolated DB only) ---
const regA = await call("/api/auth", {
  method: "POST",
  body: { action: "register", name: "Proto A", email: emailA, password: PASS, deviceId: DEVICE_A },
});
check("register A", regA.status === 200, `HTTP ${regA.status} ${JSON.stringify(regA.json).slice(0, 120)}`);
const regB = await call("/api/auth", {
  method: "POST",
  body: { action: "register", name: "Proto B", email: emailB, password: PASS, deviceId: DEVICE_B },
});
check("register B", regB.status === 200, `HTTP ${regB.status}`);

// --- Gate 1: device binding at login ---
const wrongHeader = await call("/api/auth", {
  method: "POST",
  deviceId: "totally-other-device",
  body: { action: "mobile_login", email: emailA, password: PASS, deviceId: DEVICE_A },
});
check("login header/body device mismatch -> 403", wrongHeader.status === 403, `HTTP ${wrongHeader.status}`);

const noDevice = await call("/api/auth", {
  method: "POST",
  body: { action: "mobile_login", email: emailA, password: PASS },
});
check("login without deviceId -> 400", noDevice.status === 400, `HTTP ${noDevice.status}`);

const login = await call("/api/auth", {
  method: "POST",
  deviceId: DEVICE_A,
  body: { action: "mobile_login", email: emailA, password: PASS, deviceId: DEVICE_A },
});
check("mobile_login correct device -> tokens", login.status === 200 && !!login.json.accessToken && !!login.json.refreshToken, `HTTP ${login.status}`);
let access = login.json.accessToken;
let refresh = login.json.refreshToken;
const userAId = login.json.user?.id;

// --- Gate 1: Bearer without/with wrong device header ---
const noHeader = await call("/api/finance", { token: access });
check("Bearer without x-device-id -> 403", noHeader.status === 403, `HTTP ${noHeader.status}`);
const wrongDevice = await call("/api/finance", { token: access, deviceId: DEVICE_B });
check("Bearer with wrong device -> 403", wrongDevice.status === 403, `HTTP ${wrongDevice.status}`);
const okFin = await call("/api/finance", { token: access, deviceId: DEVICE_A });
check("Bearer correct device -> 200 + provisioned accounts", okFin.status === 200 && Array.isArray(okFin.json.accounts) && okFin.json.accounts.length >= 1, `HTTP ${okFin.status}`);
const cashAccount = (okFin.json.accounts || []).find((a) => a.name.includes("كاش") && !a.name.includes("فودافون")) || okFin.json.accounts?.[0];

// --- Gate 1: concurrent refresh (atomic rotation) ---
const [r1, r2] = await Promise.all([
  call("/api/auth", { method: "POST", deviceId: DEVICE_A, body: { action: "mobile_refresh", refreshToken: refresh, deviceId: DEVICE_A } }),
  call("/api/auth", { method: "POST", deviceId: DEVICE_A, body: { action: "mobile_refresh", refreshToken: refresh, deviceId: DEVICE_A } }),
]);
const okCount = [r1, r2].filter((r) => r.status === 200).length;
check("concurrent refresh: exactly one winner", okCount === 1, `statuses ${r1.status}/${r2.status}`);
const winnerRefresh = (r1.status === 200 ? r1.json.refreshToken : r2.status === 200 ? r2.json.refreshToken : null);
const branchCheck = winnerRefresh
  ? await call("/api/auth", { method: "POST", deviceId: DEVICE_A, body: { action: "mobile_refresh", refreshToken: winnerRefresh, deviceId: DEVICE_A } })
  : { status: -1 };
check("reuse kills family: winner branch also dead", branchCheck.status === 401, `HTTP ${branchCheck.status}`);

// --- Fresh login, sequential rotation, then reuse kills successor ---
const relogin = await call("/api/auth", {
  method: "POST",
  deviceId: DEVICE_A,
  body: { action: "mobile_login", email: emailA, password: PASS, deviceId: DEVICE_A },
});
access = relogin.json.accessToken;
refresh = relogin.json.refreshToken;
const rot1 = await call("/api/auth", { method: "POST", deviceId: DEVICE_A, body: { action: "mobile_refresh", refreshToken: refresh, deviceId: DEVICE_A } });
check("sequential rotate ok", rot1.status === 200 && !!rot1.json.refreshToken, `HTTP ${rot1.status}`);
const rot2Reuse = await call("/api/auth", { method: "POST", deviceId: DEVICE_A, body: { action: "mobile_refresh", refreshToken: refresh, deviceId: DEVICE_A } });
check("reusing rotated token -> 401", rot2Reuse.status === 401, `HTTP ${rot2Reuse.status}`);
const successorDead = rot1.json.refreshToken
  ? await call("/api/auth", { method: "POST", deviceId: DEVICE_A, body: { action: "mobile_refresh", refreshToken: rot1.json.refreshToken, deviceId: DEVICE_A } })
  : { status: -1 };
check("family revoked after reuse (successor dead)", successorDead.status === 401, `HTTP ${successorDead.status}`);

// --- Gate 1: session_version bump kills access + refresh ---
const relogin2 = await call("/api/auth", {
  method: "POST",
  deviceId: DEVICE_A,
  body: { action: "mobile_login", email: emailA, password: PASS, deviceId: DEVICE_A },
});
access = relogin2.json.accessToken;
refresh = relogin2.json.refreshToken;
if (SERVICE_KEY && SB_URL && userAId) {
  const cur = await (await fetch(`${SB_URL}/rest/v1/users?id=eq.${userAId}&select=session_version`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  })).json();
  const nextVer = (cur?.[0]?.session_version ?? 0) + 1;
  const patch = await fetch(`${SB_URL}/rest/v1/users?id=eq.${userAId}`, {
    method: "PATCH",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({ session_version: nextVer }),
  });
  check("isolated DB session_version bump applied", patch.ok, `HTTP ${patch.status}`);
  const afterBumpFin = await call("/api/finance", { token: access, deviceId: DEVICE_A });
  check("old access token rejected after version bump", afterBumpFin.status === 401 || afterBumpFin.status === 403, `HTTP ${afterBumpFin.status}`);
  const afterBumpRef = await call("/api/auth", { method: "POST", deviceId: DEVICE_A, body: { action: "mobile_refresh", refreshToken: refresh, deviceId: DEVICE_A } });
  check("old refresh token rejected after version bump", afterBumpRef.status === 401, `HTTP ${afterBumpRef.status}`);
} else {
  console.log("SKIP  version-bump checks (no service key in env)");
}

// --- Fresh login for Gate 4 ---
const login3 = await call("/api/auth", {
  method: "POST",
  deviceId: DEVICE_A,
  body: { action: "mobile_login", email: emailA, password: PASS, deviceId: DEVICE_A },
});
access = login3.json.accessToken;
refresh = login3.json.refreshToken;
check("re-login after invalidation", login3.status === 200, `HTTP ${login3.status}`);
const fin2 = await call("/api/finance", { token: access, deviceId: DEVICE_A });
const cash2 = (fin2.json.accounts || []).find((a) => a.id === cashAccount?.id) || fin2.json.accounts?.[0];

// --- Gate 4: AMBIG 409 (no ledger write) ---
const ambig = await call("/api/assistant", {
  method: "POST",
  token: access,
  deviceId: DEVICE_A,
  body: {
    confirmAction: {
      type: "expense", amount: 50000, amountEgp: 500, description: "تبس", category: "أخرى",
      accountId: cash2?.id, accountName: "الكاش", needsTypeConfirmation: true,
      idempotencyKey: `proto-ambig-${stamp}`,
    },
  },
});
check("AMBIG confirm without user choice -> 409", ambig.status === 409, `HTTP ${ambig.status}`);

// --- Gate 4: happy confirm + idempotent replay (exactly one ledger row) ---
const confirmBody = {
  confirmAction: {
    type: "expense", amount: 50000, amountEgp: 500, description: "بنزين تجريبي", category: "مواصلات",
    accountId: cash2?.id, accountName: cash2?.name, idempotencyKey: `proto-confirm-${stamp}`,
  },
};
const c1 = await call("/api/assistant", { method: "POST", token: access, deviceId: DEVICE_A, body: confirmBody });
check("confirm expense -> 200 + transaction", c1.status === 200 && !!c1.json.transaction?.id, `HTTP ${c1.status}`);
const finAfter1 = await call("/api/finance", { token: access, deviceId: DEVICE_A });
const balAfter1 = (finAfter1.json.accounts || []).find((a) => a.id === cash2?.id)?.balance;
const c2 = await call("/api/assistant", { method: "POST", token: access, deviceId: DEVICE_A, body: confirmBody });
check("replay same idempotencyKey -> dedupe same transaction", c2.status === 200 && c2.json.transaction?.id === c1.json.transaction?.id, `HTTP ${c2.status} id1=${c1.json.transaction?.id} id2=${c2.json.transaction?.id}`);
const finAfter2 = await call("/api/finance", { token: access, deviceId: DEVICE_A });
const balAfter2 = (finAfter2.json.accounts || []).find((a) => a.id === cash2?.id)?.balance;
check("balance unchanged after replay (exactly one debit)", balAfter1 === balAfter2 && balAfter1 === -50000, `bal1=${balAfter1} bal2=${balAfter2}`);

// --- Gate 4: tenant isolation (B cannot see A's ledger) ---
const loginB = await call("/api/auth", {
  method: "POST",
  deviceId: DEVICE_B,
  body: { action: "mobile_login", email: emailB, password: PASS, deviceId: DEVICE_B },
});
const finB = await call("/api/finance", { token: loginB.json.accessToken, deviceId: DEVICE_B });
const aIds = new Set((finAfter2.json.accounts || []).map((a) => a.id));
const bIds = (finB.json.accounts || []).map((a) => a.id);
check("B accounts disjoint from A", bIds.every((id) => !aIds.has(id)), `B=${JSON.stringify(bIds)}`);
const bTxIds = new Set((finB.json.recentTransactions || finB.json.transactions || []).map((t) => t.id));
check("B cannot see A's transaction", !bTxIds.has(c1.json.transaction?.id), "");

// --- Device logout revokes only that device ---
const logoutRes = await call("/api/auth", {
  method: "POST",
  deviceId: DEVICE_A,
  body: { action: "mobile_logout", refreshToken: refresh },
});
check("mobile_logout -> 200", logoutRes.status === 200, `HTTP ${logoutRes.status}`);
const afterLogout = await call("/api/auth", { method: "POST", deviceId: DEVICE_A, body: { action: "mobile_refresh", refreshToken: refresh, deviceId: DEVICE_A } });
check("refresh after device logout -> 401", afterLogout.status === 401, `HTTP ${afterLogout.status}`);

console.log(failures === 0 ? "\nALL LIVE GATE CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
