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
