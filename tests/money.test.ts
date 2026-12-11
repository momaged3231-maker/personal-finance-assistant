import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  egpToPiastresStrict,
  assertPiastres,
  resolvePiastres,
} from "../lib/money";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("EGP → piastres boundaries: 999 / 1000 / 1500 / 10000 EGP stay exact", () => {
  assert.equal(egpToPiastresStrict(999), 99_900);
  assert.equal(egpToPiastresStrict(1000), 100_000);
  assert.equal(egpToPiastresStrict(1500), 150_000); // regression: old heuristic made this 1_500
  assert.equal(egpToPiastresStrict(10_000), 1_000_000);
  assert.equal(egpToPiastresStrict(0.01), 1);
  assert.equal(egpToPiastresStrict("1500"), 150_000);
  assert.equal(egpToPiastresStrict(750.5), 75_050);
});

test("resolvePiastres: explicit amountEgp is EGP at any size", () => {
  const opts = { egpField: "amountEgp", piastresField: "amountPiastres", legacyField: "amount" };
  assert.equal(resolvePiastres({ amountEgp: 1500 }, opts), 150_000);
  assert.equal(resolvePiastres({ amountEgp: 5 }, opts), 500);
});

test("resolvePiastres: explicit amountPiastres is exact integer piastres", () => {
  const opts = { egpField: "amountEgp", piastresField: "amountPiastres", legacyField: "amount" };
  assert.equal(resolvePiastres({ amountPiastres: 500 }, opts), 500); // 5 EGP, not 500 EGP
  assert.equal(resolvePiastres({ amountPiastres: 150_000 }, opts), 150_000);
  // Explicit piastres wins over EGP when both are present.
  assert.equal(resolvePiastres({ amountPiastres: 700, amountEgp: 1500 }, opts), 700);
});

test("resolvePiastres: legacy amount field is EGP (modal compatibility)", () => {
  const opts = { egpField: "amountEgp", legacyField: "amount" };
  assert.equal(resolvePiastres({ amount: 1500 }, opts), 150_000);
  assert.equal(resolvePiastres({ amount: "200" }, opts), 20_000);
});

test("resolvePiastres rejects zero/negative/garbage for positive amounts", () => {
  const opts = { egpField: "amountEgp", legacyField: "amount" };
  for (const bad of [0, -5, "abc", "", NaN, Infinity, null, undefined]) {
    assert.throws(() => resolvePiastres({ amountEgp: bad }, opts), RangeError, String(bad));
  }
  assert.throws(() => resolvePiastres({}, opts), RangeError);
  assert.throws(() => resolvePiastres({ amountPiastres: 1.5 }, { piastresField: "amountPiastres" }), RangeError);
  assert.throws(() => resolvePiastres({ amountPiastres: -100 }, { piastresField: "amountPiastres" }), RangeError);
});

test("resolvePiastres: allowZero permits 0 (opening balances)", () => {
  assert.equal(resolvePiastres({ openingBalanceEgp: 0 }, { egpField: "openingBalanceEgp", allowZero: true }), 0);
});

test("assertPiastres guards internal piastres values", () => {
  assert.equal(assertPiastres(150_000), 150_000);
  assert.throws(() => assertPiastres(0), RangeError);
  assert.throws(() => assertPiastres(-100), RangeError);
  assert.throws(() => assertPiastres(1.5), RangeError);
  assert.throws(() => assertPiastres("abc"), RangeError);
  assert.equal(assertPiastres(0, { allowZero: true }), 0);
});

test("regression: finance route has no >1000 heuristic; callers use explicit fields", () => {
  const route = readFileSync(join(root, "app/api/finance/route.ts"), "utf8");
  assert.equal(route.includes("> 1000"), false);
  assert.equal(route.includes("amountEgp"), true);

  const parser = readFileSync(join(root, "components/dashboard/SmartParserModal.tsx"), "utf8");
  assert.equal(parser.includes("amountPiastres: parsedResult.amount"), true);

  for (const modal of ["ExpenseModal", "IncomeModal", "TransferModal", "EditTransactionModal"]) {
    const src = readFileSync(join(root, `components/transactions/${modal}.tsx`), "utf8");
    assert.equal(src.includes("amountEgp"), true, modal);
  }
});
