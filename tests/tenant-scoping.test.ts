import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("F3: requireTenantUserId rejects missing/invalid tenant ids, accepts valid", async () => {
  const { requireTenantUserId } = await import("../lib/user-session");
  assert.equal(requireTenantUserId(7), 7);
  for (const bad of [undefined, null, 0, -3, 1.5, NaN] as Array<unknown>) {
    assert.throws(
      () => requireTenantUserId(bad as number),
      (e: unknown) => e instanceof RangeError && /tenant scope/.test((e as Error).message),
      String(bad)
    );
  }
});

test("F3: tenant-owned lib functions refuse to run without userId (fail closed, no user-1 fallback)", async () => {
  process.env.SUPABASE_URL = "http://127.0.0.1:9";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "dummy-staging-key";
  const finance = await import("../lib/finance");
  const asUnknown = <T>(fn: T) => fn as unknown as (...args: unknown[]) => Promise<unknown>;

  await assert.rejects(asUnknown(finance.deleteTransaction)(1), /tenant scope/);
  await assert.rejects(asUnknown(finance.getAccounts)(), /tenant scope/);
  await assert.rejects(asUnknown(finance.getSettings)(), /tenant scope/);
  await assert.rejects(asUnknown(finance.updateDebtPayment)(1, 100, undefined), /tenant scope/);
  await assert.rejects(asUnknown(finance.depositToSavingsGoal)(1, 100), /tenant scope/);
  await assert.rejects(
    asUnknown(finance.createExpense)({ amount: 100, description: "x", accountId: 1 }),
    /tenant scope/
  );
});

test("F3 regression: no optional/default userId or conditional scoping remains in finance/ai tenant functions", () => {
  for (const rel of ["lib/finance.ts", "lib/ai.ts"]) {
    const src = read(rel);
    assert.equal(src.includes("userId = 1"), false, rel);
    assert.equal(src.includes("userId?"), false, rel);
    assert.equal(src.includes("data.userId || 1"), false, rel);
    assert.equal(src.includes("if (userId)"), false, rel);
    assert.equal(src.includes("requireTenantUserId"), true, rel);
  }
});

test("F7: advanceRecurringBill requires userId and scopes update/select by user_id", () => {
  const bills = read("lib/bills.ts");
  assert.equal(bills.includes("export async function advanceRecurringBill(bill: RecurringBill, userId: number)"), true);
  const idx = bills.indexOf("export async function advanceRecurringBill");
  const body = bills.slice(idx, idx + 1800);
  assert.equal(body.includes('.eq("user_id", userId)'), true);
  assert.equal(bills.includes("advanceRecurringBill(bill, bill.user_id)"), true, "processDailyBills must pass the bill owner");
});

test("F8: device blocking is enforced in auth path and mutated atomically with audit", () => {
  const auth = read("lib/auth.ts");
  assert.equal(auth.includes("isDeviceBlocked"), true);
  // Enforcement inside requireActiveUser (every protected request):
  const reqIdx = auth.indexOf("export async function requireActiveUser()");
  const body = auth.slice(reqIdx, reqIdx + 2200);
  assert.equal(body.includes("isDeviceBlocked(presentedDeviceId || baseUser.device_id)"), true, "requireActiveUser must consult blocked_devices");
  // Login/register/google persist + check the presented device:
  const authRoute = read("app/api/auth/route.ts");
  assert.equal(authRoute.includes("isDeviceBlocked(loginDeviceId"), true);
  assert.equal(authRoute.includes("persistUserDeviceId(user.id, loginDeviceId)"), true);
  assert.equal(authRoute.includes("persistUserDeviceId(newUserId, deviceId)"), true);
  const googleRoute = read("app/api/auth/google/route.ts");
  assert.equal(googleRoute.includes("isDeviceBlocked(googleDeviceId)"), true);
  // Atomic RPCs exist and are service-role only:
  const schema = read("supabase_schema.sql");
  assert.equal(schema.includes("FUNCTION public.admin_block_device"), true);
  assert.equal(schema.includes("FUNCTION public.admin_unblock_device"), true);
  assert.equal(schema.includes("GRANT EXECUTE ON FUNCTION public.admin_block_device"), true);
  // Clients actually send the device id:
  for (const rel of ["app/login/page.tsx", "app/signup/page.tsx", "app/google/callback/page.tsx"]) {
    assert.equal(read(rel).includes("getOrCreateDeviceId()"), true, rel);
  }
  // Fail-closed: DB error during blocklist check must THROW, never return false.
  assert.equal(auth.includes("device block check unavailable"), true);
  // Session-device binding: cookie fingerprint vs presented x-device-id enforced.
  assert.equal(auth.includes("deviceFingerprint(presentedDeviceId) !== base.deviceFingerprint"), true);
  assert.equal(auth.includes("getPresentedDeviceId"), true);
  // Offline layer injects the device header on data-API requests:
  assert.equal(read("lib/offline.ts").includes('"x-device-id"'), true);
});

test("F4: updateGamEya reads paid_amount scoped by user_id (no cross-tenant read)", () => {
  const finance = read("lib/finance.ts");
  const idx = finance.indexOf("export async function updateGamEya");
  assert.ok(idx >= 0);
  const body = finance.slice(idx, idx + 2600);
  assert.equal(
    body.includes('.select("id, paid_amount").eq("id", id).eq("user_id", uid)'),
    true,
    "updateGamEya paid_amount read must be tenant-scoped"
  );
  assert.equal(
    body.includes("الجمعية غير موجودة"),
    true,
    "updateGamEya must abort before any meta write when the debt is not the caller's"
  );
});
