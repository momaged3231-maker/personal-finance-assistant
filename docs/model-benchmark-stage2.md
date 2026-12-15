# Stage 2 — Streaming + Model Benchmark (PR-38, evaluation only)

Owner decision (2026-12-15): evaluate before switching anything. The
production primary (`nvidia/nemotron-3-ultra-550b-a55b`) stays unchanged
until a candidate passes **every** quality gate below. Streaming improves
perceived latency (TTFT); it does not make generation itself faster.

## Snapshot-consistency review (PR-37 follow-up note)

Verified in code: PR-37's parallel reads are separate PostgREST
statements, **not** a single transactional snapshot. Derived sections
(obligations, upcoming bills, pace) are computed from the exact rows
fetched in that request, so they cannot diverge from the balances shown;
the residual risk is a financial write landing mid-window between
independent table reads (~0.1–1s window after PR-37 vs a 7.5s sequential
sweep before). No inconsistency has been observed in production. If one
ever is, the fix is a single-RPC `REPEATABLE READ` snapshot function —
tracked here rather than built speculatively.

## Candidates (already configured, stored server-side keys)

| Provider | Model | Role today |
|---|---|---|
| nvidia | `nvidia/nemotron-3-ultra-550b-a55b` | **Current primary** |
| groq | `qwen/qwen3.8-27b` | Configured fallback |
| openrouter | `qwen/qwen3.8-omni-flash` | Configured fallback |

## Golden suite (`lib/ai/benchmark.ts`, run via `/api/ai/test` benchmark mode)

| Case | Gate |
|---|---|
| `dialect` | Egyptian identity/style (صاحبي) |
| `arithmetic` | 2000 − 100 = 1900, fees caveat, no booking claim |
| `action_json` | Parseable ACTION_JSON, expense/50/سجائر |
| `ambig` | Clarifies direction, never claims execution |
| `rag_citation` | 1% fee, min 3 EGP, `SAHBY-EG-WALLETS-001`, review date |

Each run streams (`stream: true`) and reports `ttftMs` (first content
chunk), `latencyMs` (total), chunk count, usage tokens when the provider
returns them, and deterministic per-check pass/fail. Cost per request =
tokens × provider pricing; pricing is not stored in Sahby, so token
usage is reported for the owner's cost comparison.

## Current-primary baseline (production logs, stage-timing `modelMs`)

n=8 LLM requests across PR-36/PR-37 smokes: 22,446 · 22,869 · 30,480 ·
31,407 · 39,493 · 45,875 · 47,999 · 107,732 ms → **p50 ≈ 31.4s**,
p95 ≈ 107.7s (single slow outlier). Context assembly is no longer the
bottleneck (p50 805ms after PR-37); generation is.

## Switch criteria (all required)

1. Passes all 5 golden cases (same suite, same prompts).
2. p50 latency materially below current primary on the same cases.
3. No accounting regression: numbers only from supplied facts, AMBIG
   never claimed executed, citations present for fees/limits/taxes.
4. Rollback stays one setting away (fallback chain already configured).

## Results — first live run (2026-12-15, via PR-38 benchmark endpoint)

Identical short prompts (temp 0, stream on). Latency/TTFT here are
**relative** signals: production prompts carry the full persona +
financial context, so absolute production generation time is higher for
every model (see baseline above).

| Model | dialect | arithmetic | action_json | ambig | rag | TTFT range | Latency range |
|---|---|---|---|---|---|---|---|
| nvidia 550b (current) | ✅ | ✅* | ✅ | ✅ | ✅ | 573–3,043ms | 816–3,119ms |
| groq qwen3.8-27b | ✅ | ✅* | ✅ | ✅ | ✅ | 75–268ms | 136–365ms |
| openrouter qwen-omni | ❌ 402 | ❌ 402 | ❌ 402 | ❌ 402 | ❌ 402 | — | credits exhausted |

\* Arithmetic initially false-failed both models in the scorer (it
flagged the *negations* «ولم يتم تسجيل أي عملية» / «مفيش أي عملية
اتسجلت» as booking claims, and required restating the 2000 balance).
Content inspection showed both answers were correct (1900, before fees,
explicitly not booked). Scorer fixed negation-aware in PR-39; restating
the current balance is now informational, not a gate.

Findings:
- **Quality:** current primary and Groq candidate both pass all gates
  (after scorer fix) on this suite.
- **Speed:** Groq TTFT is ~10× lower (75–268ms vs 573–3,043ms) and total
  latency ~8–10× lower on identical prompts — streaming would show Groq
  answers almost immediately, NVIDIA after a multi-second think.
- **OpenRouter candidate is disqualified until credits are topped up**
  (402 on every case).
- Usage tokens were not returned by these providers on streamed calls,
  so cost/request must be priced from provider dashboards.

**No production switch made.** Recommendation for the owner decision:
promote `groq/qwen/qwen3.8-27b` to primary (one setting) OR keep NVIDIA
primary with Groq first fallback, then re-measure production `modelMs`
p50 on real traffic before/after. Either way the fallback chain keeps
rollback to a single setting.
