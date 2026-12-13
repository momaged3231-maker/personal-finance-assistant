import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { cookies } from "next/headers";
import { getUserByEmail, getSessionVersion, isDeviceBlocked, persistUserDeviceId, deviceFingerprint } from "@/lib/auth";
import { formatSessionCookieValue } from "@/lib/session";
import { requireSupabase } from "@/lib/supabase";
import { signValue } from "@/lib/cookie-sign";
import { hashPassword } from "@/lib/password";
import { isRateLimited } from "@/lib/rate-limit";
import { provisionNewTenant, upsertMarketingLead } from "@/lib/onboarding";

export async function POST(req: NextRequest) {
  try {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    if (isRateLimited(`google:${ip}`, 10, 10 * 60 * 1000)) {
      return NextResponse.json({ error: "طلبات كثيرة جداً. حاول بعد قليل." }, { status: 429 });
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "بيانات غير صالحة" }, { status: 400 });
    }

    const accessToken = String(body.accessToken || "");
    // Client-selected plan is intentionally ignored: signup starts free,
    // paid plans activate only after confirmed payment (see auth register).

    if (!accessToken) {
      return NextResponse.json({ error: "بيانات غير صالحة" }, { status: 400 });
    }

    // The token is the single source of truth: verify it with GoTrue
    // server-side and derive the email/name from the verified user — never
    // from the client-supplied body.
    const client = requireSupabase();
    const { data: tokenResult, error: tokenError } = await client.auth.getUser(accessToken);
    if (tokenError || !tokenResult?.user?.email) {
      return NextResponse.json({ error: "تعذر التحقق من هوية حساب جوجل" }, { status: 401 });
    }

    const verifiedEmail = tokenResult.user.email.toLowerCase();
    const googleDeviceId = typeof body.deviceId === "string" ? body.deviceId : undefined;
    if (await isDeviceBlocked(googleDeviceId)) {
      return NextResponse.json(
        { error: "هذا الجهاز محظور من الدخول إلى النظام. تواصل مع الإدارة." },
        { status: 403 }
      );
    }

    const meta = tokenResult.user.user_metadata || {};
    const googleName =
      String(meta.full_name || meta.name || "") ||
      verifiedEmail.split("@")[0];

    let user = await getUserByEmail(verifiedEmail);

    if (!user) {
      const { data: newUser, error: insertErr } = await client
        .from("users")
        .insert({
          name: googleName,
          email: verifiedEmail,
          // Google-linked accounts have no real password: store a hash of a
          // random unguessable secret so password login always fails for them.
          password: hashPassword(randomBytes(32).toString("hex")),
          phone: null,
          plan: "free",
          status: "active",
          expires_at: null,
          is_admin: false,
        })
        .select()
        .single();

      if (!insertErr) {
        const newUserId = Number((newUser as { id: number }).id);
        await provisionNewTenant(client, newUserId).catch(() => {});
        await upsertMarketingLead(client, {
          email: verifiedEmail,
          name: googleName,
          source: "google",
          userId: newUserId,
          converted: true,
        }).catch(() => {});
        user = await getUserByEmail(verifiedEmail);
      } else if (String(insertErr.code) === "23505") {
        // Concurrent creation race — re-fetch the winner.
        user = await getUserByEmail(verifiedEmail);
        if (!user) throw insertErr;
      } else {
        throw insertErr;
      }
    } else {
      // Existing account links by email.
      await upsertMarketingLead(client, {
        email: verifiedEmail,
        name: googleName,
        source: "google",
        userId: user.id,
        converted: true,
      }).catch(() => {});
    }

    if (!user) {
      return NextResponse.json({ error: "تعذر إنشاء الحساب. حاول مرة أخرى." }, { status: 500 });
    }

    if (user.is_blocked) {
      return NextResponse.json(
        { error: "تم حظر هذا الحساب من دخول النظام. يرجى التواصل مع الإدارة." },
        { status: 403 }
      );
    }
    if (await isDeviceBlocked(user.device_id)) {
      return NextResponse.json(
        { error: "هذا الجهاز محظور من الدخول إلى النظام. تواصل مع الإدارة." },
        { status: 403 }
      );
    }
    await persistUserDeviceId(user.id, googleDeviceId);

    const cookieStore = await cookies();
    cookieStore.set(
      "finance_user_id",
      signValue(
        formatSessionCookieValue(
          user.id,
          getSessionVersion(user),
          googleDeviceId || user.device_id ? deviceFingerprint(googleDeviceId || (user.device_id as string)) : undefined
        )
      ),
      {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: true,
        maxAge: 60 * 60 * 24 * 30,
      }
    );
    cookieStore.delete("finance_impersonate_user_id");

    // Persist the Google linkage so the personal-info tab can show it.
    try {
      await client
        .from("settings")
        .upsert(
          { user_id: user.id, key: "google_linked", value: "1" },
          { onConflict: "user_id,key" }
        );
    } catch {
      // non-fatal
    }

    const safe: Record<string, unknown> = { ...user };
    delete safe.password;
    return NextResponse.json({ success: true, user: safe });
  } catch (error: unknown) {
    const msg =
      error instanceof Error ? error.message : "تعذر إتمام تسجيل الدخول باستخدام جوجل";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}