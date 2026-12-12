import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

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
    body.includes('.select("paid_amount").eq("id", id).eq("user_id", uid)'),
    true,
    "updateGamEya paid_amount read must be tenant-scoped"
  );
});
