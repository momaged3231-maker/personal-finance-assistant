import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  egpToPiastresStrict,
  assertPiastres,
  resolveCommissionPercents,
  resolveCommissionRule,
  applyCommissionRule,
  resolvePiastres,
} from "../lib/money";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("per-tenant commission rule: enabled switch, mode, defaults and formulas", () => {
  // Backward compatibility: missing switch => enabled, historical formula.
  assert.deepEqual(resolveCommissionRule({}), {
    enabled: true,
    mode: "net_after_shop",
    shopCut: 10,
    userCut: 50,
  });
  assert.deepEqual(resolveCommissionRule({ commission_enabled: "1" }).enabled, true);
  assert.deepEqual(resolveCommissionRule({ commission_enabled: "true" }).enabled, true);
  for (const off of ["0", "false", "no", "off", "FALSE"]) {
    assert.equal(resolveCommissionRule({ commission_enabled: off }).enabled, false, off);
  }
  assert.equal(
    resolveCommissionRule({ commission_enabled: "maybe" }).enabled,
    true,
    "invalid values fall back to enabled"
  );
  assert.equal(
    resolveCommissionRule({ commission_mode: "direct_percent" }).mode,
    "direct_percent"
  );

  const base = resolveCommissionRule({ maintenance_shop_cut: "20", maintenance_user_cut: "60" });
  // (1000 - 20%) × 60% = 480
  assert.deepEqual(applyCommissionRule(base, 1000), {
    deductionAmount: 200,
    netAmount: 800,
    userCommission: 480,
  });
  const direct = resolveCommissionRule({
    maintenance_shop_cut: "20",
    maintenance_user_cut: "60",
    commission_mode: "direct_percent",
  });
  // 1000 × 60% = 600, no shop deduction
  assert.deepEqual(applyCommissionRule(direct, 1000), {
    deductionAmount: 0,
    netAmount: 1000,
    userCommission: 600,
  });
  // Customer-specific values never leak into another tenant's rule.
  assert.deepEqual(resolveCommissionRule({ maintenance_user_cut: "33" }).userCut, 33);
  assert.deepEqual(resolveCommissionRule({}).userCut, 50);
});

test("owner directive: commission rule is configurable per tenant, with an off switch wired through UI/API", () => {
  const settings = readFileSync(join(root, "app/settings/page.tsx"), "utf8");
  assert.equal(settings.includes("commission_enabled"), true);
  assert.equal(settings.includes("role=\"switch\""), true, "visible toggle control");
  assert.equal(settings.includes("commission_mode"), true, "formula selectable by customer");
  const route = readFileSync(join(root, "app/api/finance/route.ts"), "utf8");
  assert.equal(route.includes("resolveCommissionRule"), true);
  assert.equal(route.includes("if (!rule.enabled)"), true, "off switch honored server-side");
  const modal = readFileSync(join(root, "components/transactions/IncomeModal.tsx"), "utf8");
  assert.equal(modal.includes("commissionEnabled"), true, "calculator hidden when rule is off");
  assert.equal(modal.includes("applyCommissionRule"), true, "modal preview uses the same rule as API");
});

test("EGP → piastres boundaries: 999 / 1000 / 1500 / 10000 EGP stay exact", () => {
  assert.equal(egpToPiastresStrict(999), 99_900);
  assert.equal(egpToPiastresStrict(1000), 100_000);
  assert.equal(egpToPiastresStrict(1500), 150_000); // regression: old heuristic made this 1_500
  assert.equal(egpToPiastresStrict(10_000), 1_000_000);
  assert.equal(egpToPiastresStrict(0.01), 1);
  assert.equal(egpToPiastresStrict("1500"), 150_000);
  assert.equal(egpToPiastresStrict(750.5), 75_050);
  // Binary float noise is absorbed; real sub-piastres fractions are not.
  assert.equal(egpToPiastresStrict(19.99), 1_999);
  assert.equal(egpToPiastresStrict(0.1 + 0.2), 30);
});

test("egpToPiastresStrict rejects >2 decimal places instead of silently rounding", () => {
  for (const bad of [10.005, 1.234, 0.001, 99.999, "12.345"]) {
    assert.throws(() => egpToPiastresStrict(bad), RangeError, String(bad));
  }
  assert.throws(
    () => resolvePiastres({ amountEgp: 10.005 }, { egpField: "amountEgp" }),
    RangeError
  );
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

test("resolveCommissionPercents: UI keys win, legacy seeded keys honored, defaults 10/50", () => {
  assert.deepEqual(resolveCommissionPercents({}), { shopCut: 10, userCut: 50 });
  assert.deepEqual(
    resolveCommissionPercents({ maintenance_shop_cut: "20", maintenance_user_cut: "60" }),
    { shopCut: 20, userCut: 60 }
  );
  assert.deepEqual(
    resolveCommissionPercents({ commission_shop_cut: "5", commission_user_cut: "70" }),
    { shopCut: 5, userCut: 70 }
  );
  assert.deepEqual(
    resolveCommissionPercents({
      maintenance_shop_cut: "33",
      commission_shop_cut: "5",
      maintenance_user_cut: "44",
      commission_user_cut: "70",
    }),
    { shopCut: 33, userCut: 44 }
  );
});

test("resolveCommissionPercents: invalid or out-of-range values fall back", () => {
  assert.deepEqual(
    resolveCommissionPercents({ maintenance_shop_cut: "abc", maintenance_user_cut: "-5" }),
    { shopCut: 10, userCut: 50 }
  );
  assert.deepEqual(
    resolveCommissionPercents({ maintenance_shop_cut: "150", maintenance_user_cut: "" }),
    { shopCut: 10, userCut: 50 }
  );
  assert.deepEqual(
    resolveCommissionPercents({ maintenance_shop_cut: "0", maintenance_user_cut: "100" }),
    { shopCut: 0, userCut: 100 }
  );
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
