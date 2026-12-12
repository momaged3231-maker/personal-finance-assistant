import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { addDaysToDateString, formatLocalDateString, getTodayDateString } from "../lib/types";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("formatLocalDateString uses local components (zero-padded)", () => {
  assert.equal(formatLocalDateString(new Date(2026, 0, 5)), "2026-01-05");
  assert.equal(formatLocalDateString(new Date(2026, 11, 31)), "2026-12-31");
});

test("getTodayDateString returns a well-formed local YYYY-MM-DD", () => {
  assert.match(getTodayDateString(), /^\d{4}-\d{2}-\d{2}$/);
  // Consistency with the local formatter in this timezone:
  assert.equal(getTodayDateString(), formatLocalDateString(new Date()));
});

test("addDaysToDateString crosses month and year boundaries correctly", () => {
  assert.equal(addDaysToDateString("2026-01-31", 1), "2026-02-01");
  assert.equal(addDaysToDateString("2026-12-31", 1), "2027-01-01");
  assert.equal(addDaysToDateString("2026-03-01", -1), "2026-02-28"); // 2026 non-leap
  assert.equal(addDaysToDateString("2024-03-01", -1), "2024-02-29"); // leap year
  assert.equal(addDaysToDateString("2026-01-01", -1), "2025-12-31");
  assert.equal(addDaysToDateString("2026-06-15", 0), "2026-06-15");
});

test("regression: transaction modals and day navigation use local dates, not UTC", () => {
  const files = [
    "components/transactions/ExpenseModal.tsx",
    "components/transactions/IncomeModal.tsx",
    "components/transactions/TransferModal.tsx",
    "components/transactions/EditTransactionModal.tsx",
    "components/dashboard/SmartParserModal.tsx",
    "components/dashboard/BillsManager.tsx",
    "app/day/page.tsx",
  ];
  for (const rel of files) {
    const src = readFileSync(join(root, rel), "utf8");
    assert.equal(src.includes("new Date().toISOString()"), false, rel);
    assert.equal(src.includes("getTodayDateString"), true, rel);
  }
});
