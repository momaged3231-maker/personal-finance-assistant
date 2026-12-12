import { NextRequest, NextResponse } from "next/server";
import { requireSupabase } from "@/lib/supabase";
import { processDailyBills } from "@/lib/bills";
import { sendDueBillsPush, sendGamEyaDuePush } from "@/lib/push";
import { isCronAuthorized } from "@/lib/cron-auth";

/**
 * Daily billing cron — invoked by Vercel Cron (vercel.json) at 06:00 UTC.
 * Requires CRON_SECRET: Vercel sends Authorization: Bearer <CRON_SECRET>
 * automatically. Without the secret configured the endpoint refuses every
 * request (fail closed — no forgeable header fallbacks).
 */
export async function GET(req: NextRequest) {
  const authorized = isCronAuthorized(req.headers.get("authorization"), process.env.CRON_SECRET);

  if (!authorized) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  try {
    const client = requireSupabase();
    const { data: users } = await client.from("users").select("id");
    const ids = (users ?? []) as Array<{ id: number }>;

    const result = { advanced: 0, autoPaid: 0, pushBills: 0, pushGamEya: 0, errors: [] as string[] };

    for (const u of ids) {
      try {
        const r = await processDailyBills(u.id);
        result.advanced += r.advanced;
        result.autoPaid += r.autoPaid;
        result.errors.push(...r.errors);

        result.pushBills += await sendDueBillsPush(u.id);
        result.pushGamEya += await sendGamEyaDuePush(u.id);
      } catch (e) {
        result.errors.push(`user ${u.id}: ${e instanceof Error ? e.message : "خطأ"}`);
      }
    }

    return NextResponse.json({ success: true, ...result });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Cron error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}