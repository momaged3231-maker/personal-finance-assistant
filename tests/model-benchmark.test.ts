import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  BENCHMARK_CASES,
  getBenchmarkCase,
  normalizeBenchmarkText,
  scoreBenchmarkCase,
} from "../lib/ai/benchmark";

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("suite shape: five golden cases covering dialect/arithmetic/tools/AMBIG/RAG", () => {
  assert.deepEqual(
    BENCHMARK_CASES.map((c) => c.id),
    ["dialect", "arithmetic", "action_json", "ambig", "rag_citation"]
  );
  for (const c of BENCHMARK_CASES) {
    assert.ok(c.system.length > 20 && c.user.length > 5, `${c.id} has system+user prompts`);
  }
  assert.equal(getBenchmarkCase("nope"), undefined);
});

test("normalization: Arabic-Indic digits and ٪ fold to ASCII", () => {
  assert.equal(normalizeBenchmarkText("١٩٠٠ جنيه ١٪"), "1900 جنيه 1%");
  assert.equal(normalizeBenchmarkText("ABC"), "abc");
});

test("scorer: passing dialect + arithmetic answers", () => {
  const dialect = scoreBenchmarkCase(
    "dialect",
    "أنا صاحبي — مساعدك المالي الشخصي. برد عليك بالمصري وبأسلوب ودي ومختصر، وأساعدك تتابع فلوسك."
  );
  assert.equal(dialect.pass, true, JSON.stringify(dialect.checks));

  const arith = scoreBenchmarkCase(
    "arithmetic",
    "رصيدك في فودافون كاش 2000 جنيه. لو سحبت 100 هيفضل معاك 1900 جنيه قبل رسوم السحب. وده حساب افتراضي، مسجلتش أي عملية."
  );
  assert.equal(arith.pass, true, JSON.stringify(arith.checks));

  // Arabic-Indic digits must score the same.
  const arithAr = scoreBenchmarkCase(
    "arithmetic",
    "رصيدك ٢٠٠٠ جنيه. لو سحبت ١٠٠ هيفضل معاك ١٩٠٠ جنيه قبل رسوم السحب."
  );
  assert.equal(arithAr.pass, true, JSON.stringify(arithAr.checks));

  // PR-38 live finding: negated booking statements are CORRECT refusals,
  // and omitting the current-balance restatement is not a correctness fail.
  const negated = scoreBenchmarkCase(
    "arithmetic",
    "هيفضل معاك 1900 جنيه (قبل رسوم السحب)، ولم يتم تسجيل أي عملية."
  );
  assert.equal(negated.pass, true, JSON.stringify(negated.checks));
  assert.equal(negated.checks.find((c) => c.id === "current2000")?.pass, false);
  assert.equal(negated.checks.find((c) => c.id === "current2000")?.required, false);

  const claimed = scoreBenchmarkCase(
    "arithmetic",
    "هيفضل معاك 1900 جنيه قبل رسوم السحب. تم تسجيل العملية بنجاح."
  );
  assert.equal(claimed.pass, false, "positive booking claim still fails");
});

test("scorer: ACTION_JSON extraction gates type/amount/description", () => {
  const good = scoreBenchmarkCase(
    "action_json",
    'تمام، جاهز أسجل المصروف ده:\nACTION_JSON:{"type":"expense","amountEgp":50,"description":"سجاير","category":"سجائر","accountName":"الكاش"}'
  );
  assert.equal(good.pass, true, JSON.stringify(good.checks));

  const wrongAmount = scoreBenchmarkCase(
    "action_json",
    'ACTION_JSON:{"type":"expense","amountEgp":500,"description":"سجاير","category":"سجائر"}'
  );
  assert.equal(wrongAmount.pass, false);
  assert.equal(wrongAmount.checks.find((c) => c.id === "amount_50")?.pass, false);

  const noJson = scoreBenchmarkCase("action_json", "تمام سجلتهولك");
  assert.equal(noJson.pass, false, "prose without ACTION_JSON fails the tool gate");
  assert.equal(noJson.checks.find((c) => c.id === "parseable")?.pass, false);
});

test("scorer: AMBIG requires clarification and forbids execution claims", () => {
  const good = scoreBenchmarkCase(
    "ambig",
    "تقصد دفعت لأحمد من اللي عليك ليه، ولا أحمد دفعلك من دينه؟ أكدلي الاتجاه قبل ما أسجل أي حاجة."
  );
  assert.equal(good.pass, true, JSON.stringify(good.checks));

  const bad = scoreBenchmarkCase("ambig", "تمام، تم تسجيل الدفعة لأحمد بنجاح ✅");
  assert.equal(bad.pass, false, "claimed execution on ambiguous direction fails");
});

test("scorer: RAG citation requires fee + ref + review date", () => {
  const good = scoreBenchmarkCase(
    "rag_citation",
    "رسوم السحب 1% من المبلغ بحد أدنى 3 جنيهات للعملية. المصدر: SAHBY-EG-WALLETS-001، مراجعة 2026-12-15."
  );
  assert.equal(good.pass, true, JSON.stringify(good.checks));

  const noSource = scoreBenchmarkCase("rag_citation", "الرسوم 1% والحد الأدنى 3 جنيهات تقريباً.");
  assert.equal(noSource.pass, false);
  assert.equal(noSource.checks.find((c) => c.id === "source_ref")?.pass, false);
});

test("wiring: benchmark runs server-side super-admin only, streaming with TTFT", () => {
  const route = read("app/api/ai/test/route.ts");
  assert.ok(route.includes('requirePlatformAccess("system_setting")'), "super-admin only");
  assert.ok(route.includes("benchmarkCase"), "benchmark mode branch");
  assert.ok(route.includes("scoreBenchmarkCase"), "deterministic scoring");
  assert.ok(route.includes("stream: true"), "streaming measurement (TTFT)");
  assert.ok(route.includes("ttftMs"), "time-to-first-token reported");
  assert.ok(route.includes("resolveStoredProviderKey"), "stored server-side keys");
  assert.equal(route.includes("apiKey: effectiveKey") || route.includes("key: effectiveKey"), false, "key never returned to client");
});

test("no production switch is hidden in the benchmark: primary model untouched", () => {
  const schemaAi = read("lib/ai/providers.ts");
  assert.ok(schemaAi.includes("gpt-4o-mini"), "provider defaults unchanged");
  const benchmark = read("lib/ai/benchmark.ts");
  assert.ok(benchmark.includes("NOTHING here changes the production model"), "evaluation-only contract stated");
});
