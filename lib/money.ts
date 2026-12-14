/**
 * Canonical money contract.
 *
 * - Storage & internal lib functions (lib/finance, lib/bills): **piastres**
 *   (integer, 1 EGP = 100 piastres). Never floats, never EGP.
 * - HTTP API (`/api/finance`, `/api/bills`): **EGP** via explicit fields
 *   (`amountEgp`, `targetAmountEgp`, …) or explicit piastres via `*Piastres`
 *   fields when the client already holds exact integer piastres
 *   (e.g. SmartParser sends the parser's `amountPiastres`).
 * - Legacy `amount`-style fields are interpreted as **EGP** — the unit every
 *   UI modal has always sent. The old `> 1000 ⇒ piastres` heuristic is gone:
 *   it corrupted any EGP amount above 1000 (1500 ج.م → 15 ج.م) and any
 *   sub-10-EGP amount arriving in piastres (5 ج.م → 500 ج.م).
 *
 * Every function here throws RangeError on invalid input; API routes map
 * RangeError to HTTP 400.
 */

function toFiniteNumber(value: unknown): number {
  const num = typeof value === "string" ? Number(value.trim()) : value;
  if (typeof num !== "number" || !Number.isFinite(num)) {
    throw new RangeError("مبلغ غير صالح");
  }
  return num;
}

/**
 * Strict EGP → piastres. Rejects non-finite input and amounts with more
 * than 2 decimal places instead of silently rounding the user's money
 * (10.005 EGP is an error, not 10.00 or 10.01). Does NOT check sign.
 * The 1e-6 tolerance only absorbs binary floating-point representation
 * noise (e.g. 19.99 * 100), never a real fraction of a piastres.
 */
export function egpToPiastresStrict(value: unknown): number {
  const scaled = toFiniteNumber(value) * 100;
  const piastres = Math.round(scaled);
  if (Math.abs(scaled - piastres) > 1e-6) {
    throw new RangeError("المبلغ يجب أن يكون بمنزلتين عشريتين على الأكثر");
  }
  if (!Number.isSafeInteger(piastres)) throw new RangeError("مبلغ كبير جداً");
  return piastres;
}

/** Validate an amount that must already be integer piastres. */
export function assertPiastres(
  value: unknown,
  opts: { allowZero?: boolean; allowNegative?: boolean; field?: string } = {}
): number {
  const num = typeof value === "string" ? Number(value.trim()) : value;
  const field = opts.field || "المبلغ";
  if (typeof num !== "number" || !Number.isSafeInteger(num)) {
    throw new RangeError(`${field} يجب أن يكون رقماً صحيحاً بالقرش`);
  }
  if (!opts.allowNegative && num < 0) throw new RangeError(`${field} لا يمكن أن يكون سالباً`);
  if (!opts.allowZero && num === 0) throw new RangeError(`${field} يجب أن يكون أكبر من صفر`);
  return num;
}

export interface CommissionPercents {
  shopCut: number;
  userCut: number;
}

function parsePercent(raw: string | undefined, fallback: number): number {
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : fallback;
}

/**
 * Resolve commission percentages from user settings. Keys written by the
 * Settings UI are `maintenance_shop_cut` / `maintenance_user_cut`; older
 * seeded rows used `commission_shop_cut` / `commission_user_cut` — both are
 * honored (UI keys win). Anything missing/out-of-range falls back to the
 * historical defaults (10% shop deduction, 50% user share).
 */
export function resolveCommissionPercents(
  settings: Record<string, string | undefined>
): CommissionPercents {
  return {
    shopCut: parsePercent(settings.maintenance_shop_cut ?? settings.commission_shop_cut, 10),
    userCut: parsePercent(settings.maintenance_user_cut ?? settings.commission_user_cut, 50),
  };
}

export type CommissionMode = "net_after_shop" | "direct_percent";

/** Per-tenant commission rule — each customer configures their own. */
export interface CommissionRule {
  enabled: boolean;
  mode: CommissionMode;
  shopCut: number;
  userCut: number;
}

function parseFlag(raw: string | undefined, fallback: boolean): boolean {
  if (raw == null || String(raw).trim() === "") return fallback;
  const v = String(raw).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  return fallback;
}

/**
 * Resolve the customer's own commission rule from their `settings` row.
 * `commission_enabled` is the owner-controlled off switch (default ON for
 * backward compatibility); `commission_mode` selects the formula:
 * - net_after_shop (historical): (gross - shop%) × user%
 * - direct_percent: gross × user% (no shop deduction)
 */
export function resolveCommissionRule(
  settings: Record<string, string | undefined>
): CommissionRule {
  const base = resolveCommissionPercents(settings);
  return {
    enabled: parseFlag(settings.commission_enabled, true),
    mode: settings.commission_mode === "direct_percent" ? "direct_percent" : "net_after_shop",
    shopCut: base.shopCut,
    userCut: base.userCut,
  };
}

/** Apply a resolved rule to a gross EGP amount. */
export function applyCommissionRule(rule: CommissionRule, grossAmount: number) {
  if (rule.mode === "direct_percent") {
    const userCommission = grossAmount * (rule.userCut / 100);
    return {
      deductionAmount: 0,
      netAmount: grossAmount,
      userCommission: Math.round(userCommission * 100) / 100,
    };
  }
  const base = resolveCommissionPercents({
    maintenance_shop_cut: String(rule.shopCut),
    maintenance_user_cut: String(rule.userCut),
  });
  const { deductionAmount, netAmount, userCommission } = calculateCommissionLike(
    grossAmount,
    base.shopCut,
    base.userCut
  );
  return { deductionAmount, netAmount, userCommission };
}

// Local mirror of lib/types.calculateCommission (money.ts must stay
// dependency-free of React-facing modules); identical rounding contract.
function calculateCommissionLike(gross: number, shopCut: number, userCut: number) {
  const shopDeduction = gross * (shopCut / 100);
  const net = gross - shopDeduction;
  const userCommission = net * (userCut / 100);
  return {
    deductionAmount: Math.round(shopDeduction * 100) / 100,
    netAmount: Math.round(net * 100) / 100,
    userCommission: Math.round(userCommission * 100) / 100,
  };
}

export interface ResolvePiastresOptions {
  /** Explicit EGP field, e.g. "amountEgp". Takes precedence over legacyField. */
  egpField?: string;
  /** Explicit piastres field, e.g. "amountPiastres". Highest precedence. */
  piastresField?: string;
  /** Legacy field name — always interpreted as EGP. */
  legacyField?: string;
  allowZero?: boolean;
  allowNegative?: boolean;
}

/**
 * Resolve a request body's amount to piastres using the canonical contract:
 * `*Piastres` (exact) > `*Egp` > legacy field (EGP).
 */
export function resolvePiastres(
  body: Record<string, unknown>,
  opts: ResolvePiastresOptions
): number {
  if (opts.piastresField && body[opts.piastresField] != null) {
    return assertPiastres(body[opts.piastresField], {
      allowZero: opts.allowZero,
      allowNegative: opts.allowNegative,
      field: opts.piastresField,
    });
  }

  const raw =
    (opts.egpField && body[opts.egpField] != null ? body[opts.egpField] : undefined) ??
    (opts.legacyField ? body[opts.legacyField] : undefined);

  if (raw == null) throw new RangeError("المبلغ مطلوب");

  const piastres = egpToPiastresStrict(raw);
  if (!opts.allowNegative && piastres < 0) throw new RangeError("المبلغ لا يمكن أن يكون سالباً");
  if (!opts.allowZero && piastres === 0) throw new RangeError("المبلغ يجب أن يكون أكبر من صفر");
  if (!Number.isSafeInteger(piastres)) throw new RangeError("مبلغ كبير جداً");
  return piastres;
}
