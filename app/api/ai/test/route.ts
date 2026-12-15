import { NextRequest, NextResponse } from "next/server";
import { requirePlatformAccess } from "@/lib/auth";
import { getSettings, getSystemSettings } from "@/lib/finance";
import { resolveStoredProviderKey } from "@/lib/platform";
import { AI_PROVIDERS } from "@/lib/providers";
import { getBenchmarkCase, scoreBenchmarkCase } from "@/lib/ai/benchmark";

// Benchmark calls run streamed model calls (up to ~90s server-side timeout).
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  try {
    // Provider testing runs server-side (stored keys never reach the
    // browser) — super admin only.
    let actorId: number;
    try {
      ({ userId: actorId } = await requirePlatformAccess("system_setting"));
    } catch (e) {
      if (e instanceof Response) return e;
      throw e;
    }

    const body = await req.json();
    const { baseUrl, apiKey, model, provider, benchmarkCase } = body;

    if (!model || !String(model).trim()) {
      return NextResponse.json(
        { ok: false, message: "أدخل اسم الموديل أولاً لاختباره" },
        { status: 400 }
      );
    }

    // Keys live on the server (owner directive): a typed key is used for
    // this one call only; otherwise the stored platform key is resolved
    // server-side — the browser never needs to hold it.
    const providerId = String(provider || "").trim();
    let effectiveKey = apiKey && String(apiKey).trim() ? String(apiKey).trim() : "";
    if (!effectiveKey && providerId) {
      const sys = await getSystemSettings().catch(() => ({} as Record<string, string>));
      const legacy = await getSettings(actorId).catch(() => ({} as Record<string, string>));
      effectiveKey =
        resolveStoredProviderKey(sys, providerId, legacy) ||
        (providerId === "openrouter" ? process.env.OPENROUTER_API_KEY || "" : "") ||
        (providerId === "openai" ? process.env.OPENAI_API_KEY || "" : "");
    }
    if (!effectiveKey) {
      return NextResponse.json(
        {
          ok: false,
          message:
            "لا يوجد مفتاح لهذا المزود — اكتبه هنا للاختبار لمرة واحدة أو احفظه على السيرفر أولاً من تبويب المزودين",
        },
        { status: 400 }
      );
    }

    const catalogBase = AI_PROVIDERS.find((p) => p.id === providerId)?.baseUrl;
    const base = (baseUrl || catalogBase || "https://openrouter.ai/api/v1").trim().replace(/\/+$/, "");

    // PR-38 benchmark mode (evaluation only, super-admin): run ONE golden
    // case with stream:true, measuring TTFT (first content chunk) and
    // total latency, then deterministic scoring. Stored keys stay
    // server-side; the reply never contains key material.
    if (benchmarkCase) {
      const bench = getBenchmarkCase(String(benchmarkCase));
      if (!bench) {
        return NextResponse.json({ ok: false, message: "حالة بنشمارك غير معروفة" }, { status: 400 });
      }
      const started = Date.now();
      let ttftMs: number | null = null;
      let chunks = 0;
      let content = "";
      let usage: unknown = null;
      const consumeLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) return;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === "[DONE]") return;
        try {
          const json = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: unknown }; message?: { content?: unknown } }>;
            usage?: unknown;
          };
          const delta = json.choices?.[0]?.delta?.content || json.choices?.[0]?.message?.content || "";
          if (delta) {
            if (ttftMs === null) ttftMs = Date.now() - started;
            chunks += 1;
            content += String(delta);
            if (content.length > 12_000) content = content.slice(0, 12_000);
          }
          if (json.usage) usage = json.usage;
        } catch {
          // partial JSON line — ignore
        }
      };
      try {
        const res = await fetch(`${base}/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${effectiveKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: String(model).trim(),
            stream: true,
            messages: [
              { role: "system", content: bench.system },
              { role: "user", content: bench.user },
            ],
            max_tokens: 600,
            temperature: 0,
          }),
          signal: AbortSignal.timeout(90_000),
        });
        if (!res.ok || !res.body) {
          const detail = res.ok ? "empty body" : (await res.text().catch(() => "")).slice(0, 200);
          return NextResponse.json({
            ok: false,
            benchmark: {
              caseId: bench.id, provider: providerId, model: String(model).trim(),
              latencyMs: Date.now() - started, ttftMs, pass: false, checks: [], httpStatus: res.status, detail,
            },
          });
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) consumeLine(line);
        }
        if (buffer) consumeLine(buffer);
        // Non-streaming provider fallback: whole-body JSON in one chunk.
        if (!content && buffer) {
          try {
            const json = JSON.parse(buffer) as {
              choices?: Array<{ delta?: { content?: unknown }; message?: { content?: unknown } }>;
            };
            const whole = json.choices?.[0]?.message?.content;
            if (whole) {
              if (ttftMs === null) ttftMs = Date.now() - started;
              content = String(whole);
            }
          } catch {
            // truly empty content — scoring below will fail the case
          }
        }
      } catch (e) {
        return NextResponse.json({
          ok: false,
          benchmark: {
            caseId: bench.id, provider: providerId, model: String(model).trim(),
            latencyMs: Date.now() - started, ttftMs, pass: false, checks: [],
            detail: e instanceof Error ? e.message.slice(0, 200) : "stream failed",
          },
        });
      }
      const score = scoreBenchmarkCase(bench.id, content);
      return NextResponse.json({
        ok: true,
        benchmark: {
          caseId: bench.id,
          title: bench.title,
          provider: providerId,
          model: String(model).trim(),
          latencyMs: Date.now() - started,
          ttftMs,
          chunks,
          usage,
          pass: score.pass,
          checks: score.checks,
          contentSnippet: content.slice(0, 400),
        },
      });
    }

    // Try the real chat completion with a tiny prompt
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${effectiveKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: model.trim(),
        messages: [{ role: "user", content: "رد باختصار: تمام" }],
        max_tokens: 200,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(45000),
    });

    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON; fall through
    }

    if (res.status === 200) {
      const choices = json.choices as Array<{ message?: { content?: string | null } }> | undefined;
      const content = choices?.[0]?.message?.content;
      if (content && String(content).trim()) {
        return NextResponse.json({
          ok: true,
          status: "success",
          message: `الموديل شغال! 🎉 رد فعلي: «${String(content).trim().slice(0, 80)}${String(content).length > 80 ? "…" : ""}»`,
        });
      }
      // 200 but empty content — reasoning-style model that needs more tokens
      return NextResponse.json({
        ok: true,
        status: "success",
        message:
          "الموديل اتصل بنجاح ✅ (موديل بيفكر الأول، رسالتك طولت شوية ناقصة شوية... لو الرد جاء فاضي حاول بدالة تانية أكبر)",
      });
    }

    // Map common errors to friendly Arabic messages
    const rawMessage =
      (json.error as { message?: string } | undefined)?.message || text.slice(0, 200);
    let hint = "";
    if (res.status === 401 || /invalid.*key|unauthorized|401/i.test(rawMessage)) {
      hint = "مفتاح API غير صحيح أو منتهي. تحقق من المفتاح من إعدادات المزود.";
    } else if (res.status === 402 || /402|credits|quota|insufficient|payment/i.test(rawMessage)) {
      hint = "رصيد حسابك غير كافٍ. أضف كريدت من إعدادات المزود.";
    } else if (res.status === 404 || /model.*not found|404|unknown model/i.test(rawMessage)) {
      hint = "اسم الموديل غير موجود أو غلط. تحقق من الكتابة أو استورد قائمة الموديلات.";
    } else if (res.status === 429 || /429|rate.?limit/i.test(rawMessage)) {
      hint = "المزود بيطلب منك تمهّل (Rate Limit) شوية دلوقتي. جرّب بعد دقيقة أو غيّر الموديل.";
    } else if (/base.?url|connection|fetch failed|ECONN|ENOTFOUND|timeout/i.test(rawMessage)) {
      hint = "مش ممكن نوصّل لرابط الـ API ده. تأكد من Base URL صح.";
    }

    return NextResponse.json(
      {
        ok: false,
        status: "error",
        message: hint ? `${hint}` : "الموديل رجع خطأ. شوف التفاصيل تحت.",
        detail: rawMessage.slice(0, 300),
        httpStatus: res.status,
      },
      { status: 200 }
    );
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "خطأ غير متوقع";
    const timedOut = /timeout|aborted/i.test(msg);
    return NextResponse.json({
      ok: false,
      status: "error",
      message: timedOut
        ? "الاختبار استغرق وقت طويل وانقطع. جرّب مرة تانية أو تأكد من Base URL."
        : "حصل خطأ أثناء الاتصال بالمزود.",
      detail: msg.slice(0, 300),
    });
  }
}