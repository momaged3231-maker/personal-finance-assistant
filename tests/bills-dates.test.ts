import test from "node:test";
import assert from "node:assert/strict";

import { calculateNextDueDate } from "../lib/bills";

test("monthly day-31 bill: Jan 31 -> Feb 28 (2025, non-leap), never Mar 3", () => {
  assert.equal(calculateNextDueDate("2025-01-31", "monthly", 31), "2025-02-28");
});

test("monthly day-31 bill RECOVERS to month-end: Feb 28 -> Mar 31 (no permanent drift)", () => {
  assert.equal(calculateNextDueDate("2025-02-28", "monthly", 31), "2025-03-31");
  assert.equal(calculateNextDueDate("2025-03-31", "monthly", 31), "2025-04-30");
  assert.equal(calculateNextDueDate("2025-04-30", "monthly", 31), "2025-05-31");
});

test("monthly mid-month bills keep their day", () => {
  assert.equal(calculateNextDueDate("2025-01-15", "monthly", 15), "2025-02-15");
  assert.equal(calculateNextDueDate("2025-12-15", "monthly", 15), "2026-01-15");
});

test("quarterly day-31: Oct 31 -> Jan 31, Jan 31 -> Apr 30", () => {
  assert.equal(calculateNextDueDate("2025-10-31", "quarterly", 31), "2026-01-31");
  assert.equal(calculateNextDueDate("2025-01-31", "quarterly", 31), "2025-04-30");
});

test("yearly leap-day bill clamps to Feb 28 in non-leap years and recovers", () => {
  assert.equal(calculateNextDueDate("2024-02-29", "yearly", 29), "2025-02-28");
  assert.equal(calculateNextDueDate("2025-02-28", "yearly", 29), "2026-02-28");
  assert.equal(calculateNextDueDate("2027-02-28", "yearly", 29), "2028-02-29");
});

test("weekly adds exactly 7 days across month boundaries", () => {
  assert.equal(calculateNextDueDate("2025-01-28", "weekly", 28), "2025-02-04");
  assert.equal(calculateNextDueDate("2025-12-28", "weekly", 28), "2026-01-04");
});

test("falls back to current due day when dayOfMonth is omitted", () => {
  assert.equal(calculateNextDueDate("2025-01-31", "monthly"), "2025-02-28");
  assert.equal(calculateNextDueDate("2025-06-10", "monthly"), "2025-07-10");
});

test("rejects malformed due dates instead of producing garbage", () => {
  assert.throws(() => calculateNextDueDate("not-a-date", "monthly", 1));
  assert.throws(() => calculateNextDueDate("", "weekly", 1));
});
