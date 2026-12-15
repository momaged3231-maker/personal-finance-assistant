import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  tokenizeKnowledgeQuery,
  buildTsQuery,
  isFactSensitiveQuestion,
  buildKnowledgeNotice,
  searchKnowledgeDetailed,
} from "../lib/knowledge";
import {
  loadPersonaSettings,
  DEFAULT_ASSISTANT_NAME,
  DEFAULT_AI_TONE,
  DEFAULT_PERSONA,
} from "../lib/ai/persona";
import { buildSystemPrompt, type SystemPromptInput } from "../lib/ai/prompts";
import { classifyIntent } from "../lib/ai/intents/classify";

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function promptInput(overrides: Partial<SystemPromptInput> = {}): SystemPromptInput {
  return {
    assistantName: "صاحبي",
    today: { date: "2026-12-15", income: 0, expense: 0, net: 0 },
    accounts: [{ name: "فودافون كاش", balance: 200_000 }],
    month: { income: 0, salaryIncome: 0, otherIncome: 0, expense: 0 },
    topExpenses: [],
    recent: [],
    obligations: { totalObligations: 0, available: 0, billsUpcoming: [], debtsPending: [] },
    budgetAlertsText: "",
    paceInfo: "",
    habitsText: "",
    upcomingBills: [],
    debtsList: null,
    goalsList: null,
    memorySummary: null,
    userMemoryNotes: "",
    knowledgeHits: [],
    customPersona: "",
    aiTone: "",
    ...overrides,
  };
}

// Acceptance #1 + #3: stored persona and knowledge provenance actually reach
// the model prompt (name, custom instructions, tone, doc ref/dates/source).
test("identity: system-settings persona is injected; knowledge hits carry provenance", () => {
  const prompt = buildSystemPrompt(
    promptInput({
      assistantName: "صاحبي — مساعدك المالي.",
      customPersona: "اتكلم مصري ودي ومختصر",
      aiTone: "egyptian",
      knowledgeHits: [
        {
          title: "02 — المحافظ الإلكترونية",
          content: "رسوم السحب من المحفظة تختلف حسب مقدم الخدمة.",
          documentRef: "SAHBY-EG-WALLETS-001",
          version: "001",
          reviewDate: "2026-12-15",
          effectiveFrom: null,
          effectiveUntil: null,
          source: "Central Bank of Egypt regulations",
          isCurrent: true,
          isExpired: false,
        },
      ],
    })
  );
  assert.ok(prompt.includes("صاحبي — مساعدك المالي."), "stored assistant name in prompt");
  assert.ok(prompt.includes("اتكلم مصري ودي ومختصر"), "custom persona in prompt");
  assert.ok(prompt.includes("egyptian"), "tone in prompt");
  assert.ok(prompt.includes("SAHBY-EG-WALLETS-001"), "document ref cited");
  assert.ok(prompt.includes("مراجعة 2026-12-15"), "review date cited");
  assert.ok(prompt.includes("Central Bank of Egypt regulations"), "official source cited");
  assert.ok(prompt.includes("الحالة: ساري"), "current-edition status cited");
  assert.ok(prompt.includes("بدون تاريخ سريان مستقل موضح"), "missing validity stated honestly");
});

// Acceptance #5: no persona settings -> explicit defaults, NEVER an admin row.
test("persona loader: system_settings only, explicit defaults, failures logged", async () => {
  const fromSettings = await loadPersonaSettings(async () => ({
    assistant_name: "صاحبي — مساعدك المالي.",
    assistant_persona: "تعليمات مخصصة",
    ai_tone: "egyptian",
  }));
  assert.equal(fromSettings.assistantName, "صاحبي — مساعدك المالي.");
  assert.equal(fromSettings.customPersona, "تعليمات مخصصة");
  assert.equal(fromSettings.aiTone, "egyptian");

  const fromEmpty = await loadPersonaSettings(async () => ({}));
  assert.deepEqual(fromEmpty, DEFAULT_PERSONA);
  assert.equal(fromEmpty.assistantName, DEFAULT_ASSISTANT_NAME);
  assert.equal(fromEmpty.aiTone, DEFAULT_AI_TONE);

  const logged: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  try {
    const fromFailure = await loadPersonaSettings(async () => {
      throw new Error("db down");
    });
    assert.deepEqual(fromFailure, DEFAULT_PERSONA, "failure degrades to defaults, not a guess");
  } finally {
    console.error = origError;
  }
  assert.ok(logged.some((l) => l.includes("persona_load_failed")), "failure is logged, not silent");

  const src = read("lib/ai/persona.ts");
  assert.equal(src.includes("getSystemSettings"), true, "single source");
  assert.equal(src.includes("getSettings"), false, "no legacy settings fallback");
  assert.equal(src.includes("getAiConfigOwnerId"), false, "no admin-row picking");
  assert.equal(src.includes('from("users")') && src.includes("is_admin"), false, "no users-table lookup");
});

// Acceptance #2 + #6: local deterministic path stays local (no LLM forcing),
// and the hypothetical balance question still routes to BALANCE_PROJECTION.
test("local path preserved: no LLM/persona/RAG forcing; projection intact", () => {
  const ai = read("lib/ai.ts");
  const iLocal = ai.indexOf("handleLocalEgyptianQuery(userPrompt, userId)");
  const iRag = ai.indexOf("searchKnowledgeDetailed(userPrompt");
  const iPersona = ai.indexOf("loadPersonaSettings()");
  const iModel = ai.indexOf("chatWithFallback({");
  assert.ok(iLocal > 0 && iRag > iLocal, "local handlers run before RAG");
  assert.ok(iPersona > iRag && iModel > iPersona, "persona/RAG only on the LLM fallthrough");

  const localParser = read("lib/ai/local-parser.ts");
  assert.equal(localParser.includes("chatWithFallback"), false, "local parser never calls a model");
  assert.equal(localParser.includes("loadPersonaSettings"), false, "local parser needs no persona load");

  assert.equal(classifyIntent("لو سحبت 100 جنيه هيفضل معايا كام؟").intent, "balance_projection");
  assert.equal(classifyIntent("كام رصيدي في فودافون كام؟").intent, "query");
});

// Acceptance #4: fact-sensitive questions without a reliable hit must NOT be
// guessed — the prompt + user notice say so explicitly; failures are logged.
test("fact-sensitive guard: fees/limits/taxes without hits -> cannot-verify, never invented", async () => {
  assert.equal(isFactSensitiveQuestion("ايه رسوم سحب فودافون كاش؟"), true);
  assert.equal(isFactSensitiveQuestion("ايه حدود التحويل اليومي؟"), true);
  assert.equal(isFactSensitiveQuestion("شرحلي الضرائب على الدخل"), true);
  assert.equal(isFactSensitiveQuestion("كام رصيدي؟"), false);
  assert.equal(isFactSensitiveQuestion("سجل مصروف 50 جنيه"), false);

  // Tokenization drops Arabic fillers and builds an OR tsquery for ranking.
  const tokens = tokenizeKnowledgeQuery("ايه رسوم سحب فودافون كاش؟");
  assert.ok(tokens.includes("رسوم") && tokens.includes("سحب") && tokens.includes("فودافون"));
  assert.equal(tokens.includes("ايه"), false, "filler word dropped");
  assert.ok(buildTsQuery("ايه رسوم سحب فودافون كاش؟").includes("رسوم | سحب"));

  const notice = buildKnowledgeNotice(true, false);
  assert.ok(notice, "notice produced for fact-sensitive + unavailable");
  assert.match(notice.userNotice, /مش هخمّن/);
  assert.match(notice.promptNotice, /لا تخمّن/);
  assert.equal(buildKnowledgeNotice(true, true), null, "available hits -> no notice");
  assert.equal(buildKnowledgeNotice(false, false), null, "general questions degrade safely");

  const prompt = buildSystemPrompt(promptInput({ knowledgeNotice: notice.promptNotice }));
  assert.ok(prompt.includes("تعذّر التحقق") || prompt.includes("تعذر التحقق") || prompt.includes(notice.promptNotice.slice(0, 30)));
  assert.ok(prompt.includes("ممنوع تخمّن"), "rule 10 forbids inventing fees/limits/rates");

  // Empty query short-circuits without touching the DB.
  const empty = await searchKnowledgeDetailed("   ", 4);
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.hits, []);

  const knowledge = read("lib/knowledge.ts");
  assert.ok(knowledge.includes("rag_search_failed"), "RAG failures logged with stage/requestId");
  assert.ok(knowledge.includes("search_knowledge_chunks"), "ranked SQL retrieval is the primary path");
});

// Acceptance #3 (ranking/storage): SQL ranks by ts_rank, current edition
// first, superseded excluded; metadata columns exist in the schema.
test("ranking: ts_rank + current-first + superseded-excluded in SQL", () => {
  const schema = read("supabase_schema.sql");
  for (const frag of [
    "search_knowledge_chunks",
    "ts_rank(c.content_tsv",
    "supersedes_id",
    "document_ref",
    "review_date",
    "effective_from",
    "effective_until",
    "original_filename",
  ]) {
    assert.ok(schema.includes(frag), `schema contains ${frag}`);
  }
  assert.ok(
    schema.includes("NOT EXISTS (SELECT 1 FROM public.knowledge_docs n WHERE n.supersedes_id = d.id)"),
    "superseded editions excluded from retrieval"
  );
  const orderIdx = schema.indexOf("ts_rank(c.content_tsv, q.query) DESC");
  const expiredIdx = schema.indexOf("effective_until < CURRENT_DATE THEN 1 ELSE 0 END");
  assert.ok(expiredIdx > -1 && orderIdx > expiredIdx, "expired demoted before relevance ordering");
});

// Acceptance #8: tenant isolation — financial data is user-scoped; the
// knowledge corpus is platform-global but curation stays super-admin only.
test("isolation: finance user-scoped, knowledge platform-global + super-admin curation", () => {
  const finance = read("lib/finance.ts");
  assert.ok(finance.includes('.eq("user_id", userId)'), "finance reads are tenant-filtered");
  const knowledge = read("lib/knowledge.ts");
  assert.equal(knowledge.includes('eq("user_id"'), false, "knowledge retrieval is not tenant data");
  const route = read("app/api/knowledge/route.ts");
  assert.ok(route.includes('requirePlatformAccess("system_setting")'), "curation is super-admin only");
});

// Performance instrumentation (decision F): every pipeline stage is timed
// and logged by duration only — before any model change is considered.
test("timing: per-stage durations logged without content", () => {
  const ai = read("lib/ai.ts");
  for (const frag of ["assistant_stage_timing", "localMs", "ragMs", "contextMs", "personaMs", "modelMs", "requestId"]) {
    assert.ok(ai.includes(frag), `ai.ts instruments ${frag}`);
  }
  assert.ok(ai.includes('event: "assistant_stage_timing"') && ai.includes("requestId,\n        outcome"), "structured timing log with requestId + outcome");
});
