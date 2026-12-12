import { NextRequest, NextResponse } from "next/server";
import { requireActiveUserId } from "@/lib/auth";
import { analyzeReceiptImage, checkAiDailyLimit, notificationToAction } from "@/lib/ai";
import { getAccounts } from "@/lib/finance";

export async function POST(req: NextRequest) {
  try {
    let userId: number;
    try {
      userId = await requireActiveUserId();
    } catch (e) {
      if (e instanceof Response) return e;
      throw e;
    }

    const body = await req.json();
    const { imageDataUrl, text } = body;

    // 1. Bank / InstaPay / Vodafone Cash notification text → instant local parse
    if (text && typeof text === "string") {
      const accounts = await getAccounts(userId);
      const action = notificationToAction(text, accounts);
      if (!action) {
        return NextResponse.json(
          { error: "مش عارف أقرا الإشعار ده — تأكد إنك لصقت النص كامل" },
          { status: 422 }
        );
      }
      return NextResponse.json({ text: "وصلني الإشعار، جاهز أسجله كعملية:", action });
    }

    // 2. Receipt photo → AI vision
    if (imageDataUrl && typeof imageDataUrl === "string") {
      if (imageDataUrl.length > 6_000_000) {
        return NextResponse.json(
          { error: "الصورة كبيرة جداً — جرّب صورة أصغر (معظم الكاميرات شغالة)." },
          { status: 400 }
        );
      }
      // Vision analysis consumes AI quota — enforce the same daily cap
      // (paste-parsing above is local and stays free/unlimited).
      const gate = await checkAiDailyLimit(userId);
      if (!gate.allowed) {
        return NextResponse.json(
          {
            error: `وصلت لحد رسائل المساعد المجانية النهارده (${gate.limit} رسالة). الخطط المدفوعة ملهاش حد يومي.`,
            limit: gate.limit,
            usedToday: gate.usedToday,
          },
          { status: 429 }
        );
      }
      const result = await analyzeReceiptImage(imageDataUrl, userId);
      return NextResponse.json(result);
    }

    return NextResponse.json(
      { error: "ابعت صورة الفاتورة أو نص الإشعار البنكي" },
      { status: 400 }
    );
  } catch (error: unknown) {
    console.error("Scan route Error:", error);
    const msg = error instanceof Error ? error.message : "تعذر قراءة الفاتورة";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}