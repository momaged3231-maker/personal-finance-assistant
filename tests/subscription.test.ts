import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { evaluateAiDailyAllowance } from "../lib/subscription";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("AI allowance: free user under the limit is allowed", () => {
  assert.deepEqual(evaluateAiDailyAllowance({ paidActive: false, usedToday: 0, freeLimit: 15 }), {
    allowed: true,
    limit: 15,
  });
  assert.equal(evaluateAiDailyAllowance({ paidActive: false, usedToday: 14, freeLimit: 15 }).allowed, true);
});

test("AI allowance: free user at/over the limit is denied", () => {
  assert.equal(evaluateAiDailyAllowance({ paidActive: false, usedToday: 15, freeLimit: 15 }).allowed, false);
  assert.equal(evaluateAiDailyAllowance({ paidActive: false, usedToday: 99, freeLimit: 15 }).allowed, false);
  assert.equal(evaluateAiDailyAllowance({ paidActive: false, usedToday: 0, freeLimit: 0 }).allowed, false);
});

test("AI allowance: paid-active users bypass the cap entirely", () => {
  assert.deepEqual(evaluateAiDailyAllowance({ paidActive: true, usedToday: 9999, freeLimit: 15 }), {
    allowed: true,
    limit: null,
  });
});

test("AI allowance: invalid limit falls back to 15", () => {
  assert.equal(evaluateAiDailyAllowance({ paidActive: false, usedToday: 14, freeLimit: NaN }).limit, 15);
});

test("regression: signup paths never grant client-selected paid plans", () => {
  const auth = readFileSync(join(root, "app/api/auth/route.ts"), "utf8");
  assert.equal(auth.includes("planType"), false);
  assert.equal(auth.includes('plan: "free"'), true);

  const google = readFileSync(join(root, "app/api/auth/google/route.ts"), "utf8");
  assert.equal(google.includes("PLAN_DAYS"), false);
  assert.equal(google.includes('plan: "free"'), true);
});

test("regression: chat and receipt-scan enforce the daily AI limit", () => {
  const ai = readFileSync(join(root, "lib/ai/memory.ts"), "utf8");
  assert.equal(ai.includes("free_ai_daily_limit"), true);
  assert.equal(ai.includes("checkAiDailyLimit"), true);

  const assistant = readFileSync(join(root, "app/api/assistant/route.ts"), "utf8");
  assert.equal(assistant.includes("checkAiDailyLimit"), true);

  const scan = readFileSync(join(root, "app/api/assistant/scan/route.ts"), "utf8");
  assert.equal(scan.includes("checkAiDailyLimit"), true);
});
