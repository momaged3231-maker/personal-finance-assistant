import { NextRequest, NextResponse } from "next/server";
import { requirePlatformAccess } from "@/lib/auth";
import { getSettings, getSystemSettings } from "@/lib/finance";
import { resolveStoredProviderKey } from "@/lib/platform";
import { AI_PROVIDERS } from "@/lib/providers";
import { isRateLimited } from "@/lib/rate-limit";

/**
 * Model import runs server-side (owner directive: provider keys never reach
 * the website). The browser sends only the provider id (and optionally a
 * just-typed key for this one call); the stored platform key is resolved
 * here and used for the upstream /models request. Super admin only.
 */
export async function POST(req: NextRequest) {
  try {
    let actorId: number;
    try {
      ({ userId: actorId } = await requirePlatformAccess("system_setting"));
    } catch (e) {
      if (e instanceof Response) return e;
      throw e;
    }

    if (isRateLimited(`ai-models:${actorId}`, 20, 60 * 1000)) {
      return NextResponse.json(
        { ok: false, message: "طلبات كثيرة جداً. حاول بعد قليل." },
        { status: 429 }
      );
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ ok: false, message: "بيانات غير صالحة" }, { status: 400 });
    }

    const providerId = String(body.provider || "").trim();
    const provider = AI_PROVIDERS.find((p) => p.id === providerId);
    if (!provider) {
      return NextResponse.json({ ok: false, message: "مزود غير معروف" }, { status: 400 });
    }

    let effectiveKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    if (!effectiveKey) {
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
            "لا يوجد مفتاح محفوظ على السيرفر لهذا المزود — اكتبه في خانة المفتاح أو احفظه أولاً",
        },
        { status: 400 }
      );
    }

    const base = provider.baseUrl.replace(/\/+$/, "");
    const res = await fetch(`${base}/models`, {
      headers: { Authorization: `Bearer ${effectiveKey}` },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      return NextResponse.json({
        ok: false,
        message: "فشل الاتصال بالمزود — تأكد من المفتاح المحفوظ على السيرفر",
        httpStatus: res.status,
      });
    }

    const json = (await res.json().catch(() => null)) as {
      data?: Array<{ id?: unknown }>;
    } | null;
    const ids = (json?.data || [])
      .map((m) => m.id)
      .filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
      .slice(0, 500);

    if (ids.length === 0) {
      return NextResponse.json({
        ok: false,
        message: "المزود لم يرجع أي موديلات",
      });
    }
    return NextResponse.json({ ok: true, models: ids });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "خطأ غير متوقع";
    return NextResponse.json({
      ok: false,
      message: /timeout|aborted/i.test(msg)
        ? "انتهت مهلة الاتصال بالمزود. حاول مرة أخرى."
        : "فشل استيراد الموديلات",
      detail: msg.slice(0, 200),
    });
  }
}
