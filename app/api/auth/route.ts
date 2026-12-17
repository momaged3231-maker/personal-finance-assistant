import { NextRequest, NextResponse } from "next/server";
import {
  getActiveUserId,
  getUserById,
  getUserByEmail,
  getSessionVersion,
  bumpSessionVersion,
  getBaseSession,
  getImpersonationSession,
  isDeviceBlocked,
  persistUserDeviceId,
  deviceFingerprint,
} from "@/lib/auth";
import { evaluatePlatformAccess, resolvePlatformRole } from "@/lib/subscription";
import { writeAuditLog } from "@/lib/platform";
import { consumePasswordReset, SessionVersionColumnMissingError } from "@/lib/user-session";
import {
  formatImpersonationCookieValue,
  formatSessionCookieValue,
  sessionVersionMatches,
} from "@/lib/session";
import { requireSupabase } from "@/lib/supabase";
import { signValue } from "@/lib/cookie-sign";
import { hashPassword, verifyPassword, isHashedPassword, isWeakPassword } from "@/lib/password";
import { isRateLimited } from "@/lib/rate-limit";
import { provisionNewTenant, upsertMarketingLead } from "@/lib/onboarding";
import { createMobileSession, rotateMobileSession, revokeMobileSession } from "@/lib/mobile-auth";
import {
  createPasswordResetToken,
  parsePasswordResetToken,
  passwordResetFingerprintMatches,
} from "@/lib/password-reset";
import { sendPasswordResetEmail, getAppBaseUrl } from "@/lib/mailer";
import { cookies } from "next/headers";

export async function GET() {
  try {
    const cookieStore = await cookies();
    const impersonateId = cookieStore.get("finance_impersonate_user_id")?.value;
    const isImpersonating = Boolean(impersonateId);

    const activeUserId = await getActiveUserId();
    const user = activeUserId ? await getUserById(activeUserId) : null;

    return NextResponse.json({
      authenticated: Boolean(user),
      user: user ? sanitizeUser(user as unknown as Record<string, unknown>) : null,
      isImpersonating,
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Error getting session";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// Never leak the raw password column to the browser
function sanitizeUser(user: Record<string, unknown>) {
  const safe = { ...user };
  delete safe.password;
  return safe;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { action } = body;
    const cookieStore = await cookies();

    // 1. LOGIN
    if (action === "login") {
      const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
      if (isRateLimited(`login:${ip}`, 10, 10 * 60 * 1000)) {
        return NextResponse.json({ error: "محاولات كثيرة جداً. حاول بعد 10 دقائق." }, { status: 429 });
      }

      const { email, password } = body;
      if (!email || !password) {
        return NextResponse.json({ error: "يرجى إدخال البريد الإلكتروني وكلمة المرور" }, { status: 400 });
      }

      const user = await getUserByEmail(email);
      if (!user) {
        return NextResponse.json({ error: "البريد الإلكتروني أو كلمة المرور غير صحيحة" }, { status: 401 });
      }

      // Check password — hashed rows verify via scrypt; legacy plaintext rows are
      // compared once then migrated to a hash on success.
      let passwordOk = false;
      if (isHashedPassword(user.password)) {
        passwordOk = verifyPassword(password, user.password);
      } else {
        passwordOk = Boolean(user.password && user.password === password && password);
        if (passwordOk) {
          // Upgrade the legacy plaintext row to a hash (best-effort; retried on next login)
          try {
            const client = requireSupabase();
            await client.from("users").update({ password: hashPassword(password) }).eq("id", user.id);
          } catch {
            // Non-fatal: login succeeds, migration retries next time
          }
        }
      }

      if (!passwordOk) {
        return NextResponse.json({ error: "البريد الإلكتروني أو كلمة المرور غير صحيحة" }, { status: 401 });
      }

      if (user.is_blocked) {
        return NextResponse.json({ error: "تم حظر هذا الحساب من دخول النظام. يرجى التواصل مع الإدارة." }, { status: 403 });
      }

      // Device-block enforcement (F8): both the presented device and the
      // device previously recorded on the account are checked.
      const loginDeviceId = typeof body.deviceId === "string" ? body.deviceId : undefined;
      if (await isDeviceBlocked(loginDeviceId || user.device_id)) {
        return NextResponse.json({ error: "هذا الجهاز محظور من الدخول إلى النظام. تواصل مع الإدارة." }, { status: 403 });
      }
      await persistUserDeviceId(user.id, loginDeviceId);

      // Set cookie (versioned + device-bound when a device is known:
      // server re-checks version, blocklist, and presented-device fingerprint)
      const loginFpSource = loginDeviceId || user.device_id;
      cookieStore.set(
        "finance_user_id",
        signValue(
          formatSessionCookieValue(
            user.id,
            getSessionVersion(user),
            loginFpSource ? deviceFingerprint(loginFpSource) : undefined
          )
        ),
        {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: true,
        maxAge: 60 * 60 * 24 * 30, // 30 days
      });
      cookieStore.delete("finance_impersonate_user_id");

      return NextResponse.json({ success: true, user: sanitizeUser(user as unknown as Record<string, unknown>) });
    }

    // 1b. MOBILE LOGIN (PR-41 prototype, Gate 1): same password verification
    // and standing/device checks as web login, but issues Bearer tokens
    // instead of a cookie. The password is never persisted client-side.
    if (action === "mobile_login") {
      const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
      if (isRateLimited(`mobile-login:${ip}`, 10, 10 * 60 * 1000)) {
        return NextResponse.json({ error: "محاولات كثيرة جداً. حاول بعد 10 دقائق." }, { status: 429 });
      }
      const { email, password } = body;
      const loginDeviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";
      // Header/body device must agree when both are presented (PR-41):
      // prevents re-binding a session to a different device than the
      // one the client claims in the body.
      const loginHeaderDevice = (req.headers.get("x-device-id") || "").trim();
      if (loginHeaderDevice && loginDeviceId && loginHeaderDevice !== loginDeviceId) {
        return NextResponse.json({ error: "عدم تطابق بيانات الجهاز" }, { status: 403 });
      }
      if (!email || !password) {
        return NextResponse.json({ error: "يرجى إدخال البريد الإلكتروني وكلمة المرور" }, { status: 400 });
      }
      if (!loginDeviceId) {
        return NextResponse.json({ error: "معرّف الجهاز مطلوب لتسجيل دخول التطبيق" }, { status: 400 });
      }
      const user = await getUserByEmail(email);
      if (!user) {
        return NextResponse.json({ error: "البريد الإلكتروني أو كلمة المرور غير صحيحة" }, { status: 401 });
      }
      let passwordOk = false;
      if (isHashedPassword(user.password)) {
        passwordOk = verifyPassword(password, user.password);
      } else {
        passwordOk = Boolean(user.password && user.password === password && password);
        if (passwordOk) {
          try {
            const client = requireSupabase();
            await client.from("users").update({ password: hashPassword(password) }).eq("id", user.id);
          } catch {
            // Non-fatal: retries on next login (same as web login).
          }
        }
      }
      if (!passwordOk) {
        return NextResponse.json({ error: "البريد الإلكتروني أو كلمة المرور غير صحيحة" }, { status: 401 });
      }
      if (user.is_blocked) {
        return NextResponse.json({ error: "تم حظر هذا الحساب من دخول النظام. يرجى التواصل مع الإدارة." }, { status: 403 });
      }
      if (await isDeviceBlocked(loginDeviceId || user.device_id)) {
        return NextResponse.json({ error: "هذا الجهاز محظور من الدخول إلى النظام. تواصل مع الإدارة." }, { status: 403 });
      }
      await persistUserDeviceId(user.id, loginDeviceId);
      const tokens = await createMobileSession(
        user.id,
        getSessionVersion(user),
        loginDeviceId,
        deviceFingerprint(loginDeviceId)
      );
      return NextResponse.json({
        success: true,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessExpiresInSec: tokens.accessExpiresInSec,
        user: sanitizeUser(user as unknown as Record<string, unknown>),
      });
    }

    // 1c. MOBILE REFRESH: single-use rotation (reuse = family revoked).
    if (action === "mobile_refresh") {
      const refreshToken = typeof body.refreshToken === "string" ? body.refreshToken : "";
      if (!refreshToken) {
        return NextResponse.json({ error: "Refresh Token مطلوب" }, { status: 400 });
      }
      const refreshDeviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";
      const refreshHeaderDevice = (req.headers.get("x-device-id") || "").trim();
      if (refreshHeaderDevice && refreshDeviceId && refreshHeaderDevice !== refreshDeviceId) {
        return NextResponse.json({ error: "عدم تطابق بيانات الجهاز" }, { status: 403 });
      }
      const presentedDeviceId = refreshDeviceId || refreshHeaderDevice || null;
      const tokens = await rotateMobileSession(
        refreshToken,
        presentedDeviceId,
        presentedDeviceId ? deviceFingerprint(presentedDeviceId) : null
      );
      if (!tokens) {
        return NextResponse.json(
          { error: "انتهت الجلسة — سجّل الدخول مرة أخرى", unauthenticated: true },
          { status: 401 }
        );
      }
      return NextResponse.json({
        success: true,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessExpiresInSec: tokens.accessExpiresInSec,
        userId: tokens.userId,
      });
    }

    // 1d. MOBILE LOGOUT: revokes ONLY this device's session row.
    if (action === "mobile_logout") {
      const refreshToken = typeof body.refreshToken === "string" ? body.refreshToken : "";
      if (refreshToken) await revokeMobileSession(refreshToken);
      return NextResponse.json({ success: true });
    }

    // 2. REGISTER / SIGNUP
    if (action === "register") {
      const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
      if (isRateLimited(`register:${ip}`, 5, 10 * 60 * 1000)) {
        return NextResponse.json({ error: "محاولات تسجيل كثيرة جداً. حاول بعد 10 دقائق." }, { status: 429 });
      }

      const { name, email, password, phone, plan, deviceId } = body;
      if (!name || !email || !password) {
        return NextResponse.json({ error: "يرجى تعبئة جميع الحقول الإلزامية" }, { status: 400 });
      }
      if (password.length < 6) {
        return NextResponse.json({ error: "كلمة المرور يجب ألا تقل عن 6 أحرف" }, { status: 400 });
      }
      if (isWeakPassword(password)) {
        return NextResponse.json({ error: "كلمة مرور ضعيفة جداً. اختر كلمة مرور أقوى." }, { status: 400 });
      }

      const existing = await getUserByEmail(email);
      if (existing) {
        return NextResponse.json({ error: "هذا البريد الإلكتروني مسجل بالفعل. يرجى تسجيل الدخول." }, { status: 400 });
      }
      if (await isDeviceBlocked(typeof deviceId === "string" ? deviceId : undefined)) {
        return NextResponse.json({ error: "هذا الجهاز محظور من إنشاء حسابات جديدة. تواصل مع الإدارة." }, { status: 403 });
      }

      const client = requireSupabase();
      // Subscription integrity: self-serve signup NEVER grants a paid plan.
      // The client-selected plan is ignored; every new account starts free.
      // Paid plans are activated only after confirmed payment (admin sets
      // plan/status/expires_at, or a future payment webhook does).
      void plan;
      const { data: newUser, error } = await client
        .from("users")
        .insert({
          name,
          email: email.trim().toLowerCase(),
          password: hashPassword(password),
          phone: phone || null,
          plan: "free",
          status: "active",
          expires_at: null,
          is_admin: false,
        })
        .select()
        .single();

      if (error) {
        if (String(error.code) === "23505") {
          return NextResponse.json({ error: "هذا البريد الإلكتروني مسجل بالفعل. يرجى تسجيل الدخول." }, { status: 400 });
        }
        throw error;
      }

      const newUserId = Number((newUser as { id: number }).id);

      // Initialize default accounts + categories for this new tenant
      await provisionNewTenant(client, newUserId);
      await persistUserDeviceId(newUserId, deviceId);

      // Capture for marketing (source = email signup), converted immediately
      await upsertMarketingLead(client, {
        email: email.trim().toLowerCase(),
        name,
        source: "signup",
        userId: newUserId,
        converted: true,
      }).catch(() => {});

      // Auto login
      cookieStore.set(
        "finance_user_id",
        signValue(
          formatSessionCookieValue(
            newUserId,
            0,
            typeof deviceId === "string" && deviceId ? deviceFingerprint(deviceId) : undefined
          )
        ),
        {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: true,
        maxAge: 60 * 60 * 24 * 30,
      });

      const freshUser = await getUserById(newUserId);
      return NextResponse.json({ success: true, user: freshUser ? sanitizeUser(freshUser as unknown as Record<string, unknown>) : null });
    }

    // 3. IMPERSONATE (governed: super/support roles only, mandatory reason,
    //    bounded TTL, audited start — fail closed if auditing fails)
    if (action === "impersonate") {
      const { targetUserId, reason, ttlMinutes } = body;
      const cleanReason = typeof reason === "string" ? reason.trim() : "";
      if (cleanReason.length < 3) {
        return NextResponse.json(
          { error: "سبب التقمص مطلوب (3 أحرف على الأقل) — يُسجل في سجل التدقيق" },
          { status: 400 }
        );
      }
      const ttlRaw = Number(ttlMinutes ?? 15);
      const ttl = Number.isFinite(ttlRaw) ? Math.min(30, Math.max(1, Math.floor(ttlRaw))) : 15;
      const base = await getBaseSession();
      if (!base) {
        return NextResponse.json({ error: "غير مصرح", status: "unauthorized" }, { status: 401 });
      }
      const caller = await getUserById(base.userId);
      const alreadyImpersonating = Boolean(await getImpersonationSession());
      if (
        !evaluatePlatformAccess(caller, "impersonate", {
          isImpersonating: alreadyImpersonating,
          sessionVersionValid: sessionVersionMatches(base.version, getSessionVersion(caller)),
        })
      ) {
        return NextResponse.json({ error: "هذا الإجراء متاح للإدارة فقط" }, { status: 403 });
      }

      const targetUser = await getUserById(Number(targetUserId));
      if (!targetUser) {
        return NextResponse.json({ error: "المستخدم غير موجود" }, { status: 404 });
      }
      if (targetUser.id === caller!.id) {
        return NextResponse.json({ error: "لا يمكنك تقمص حسابك أنت" }, { status: 400 });
      }

      const expiresAt = Date.now() + ttl * 60 * 1000;
      try {
        await writeAuditLog({
          actorUserId: caller!.id,
          actorRole: resolvePlatformRole(caller) as string,
          action: "impersonation_start",
          targetTable: "users",
          targetId: targetUser.id,
          targetUserId: targetUser.id,
          reason: cleanReason,
          afterData: { expiresAt: new Date(expiresAt).toISOString(), ttlMinutes: ttl },
          ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null,
        });
      } catch (e) {
        console.error("Impersonation audit failed — refusing to start:", e instanceof Error ? e.message : String(e));
        return NextResponse.json({ error: "تعذر توثيق جلسة التقمص — أُلغيت العملية" }, { status: 500 });
      }

      cookieStore.set(
        "finance_impersonate_user_id",
        signValue(formatImpersonationCookieValue(targetUser.id, expiresAt)),
        {
          path: "/",
          httpOnly: true,
          sameSite: "lax",
          secure: true,
          maxAge: ttl * 60,
        }
      );

      return NextResponse.json({
        success: true,
        user: sanitizeUser(targetUser as unknown as Record<string, unknown>),
        impersonation: { expiresAt: new Date(expiresAt).toISOString(), ttlMinutes: ttl },
      });
    }

    // 4. EXIT IMPERSONATION (audited end; exit always proceeds even if audit fails)
    if (action === "exit_impersonate") {
      const base = await getBaseSession().catch(() => null);
      const imp = await getImpersonationSession().catch(() => null);
      if (base && imp) {
        try {
          const actor = await getUserById(base.userId);
          await writeAuditLog({
            actorUserId: base.userId,
            actorRole: resolvePlatformRole(actor) || "unknown",
            action: "impersonation_end",
            targetTable: "users",
            targetId: imp.userId,
            targetUserId: imp.userId,
            afterData: { expiresAt: new Date(imp.expiresAt).toISOString() },
            ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null,
          });
        } catch (e) {
          console.error("Impersonation end audit failed:", e instanceof Error ? e.message : String(e));
        }
      }
      cookieStore.delete("finance_impersonate_user_id");
      return NextResponse.json({ success: true });
    }

    // 5. LOGOUT — also bumps the session version so this cookie (and any
    //    copied/stolen copy of it, on any device) stops working immediately.
    if (action === "logout") {
      const base = await getBaseSession().catch(() => null);
      if (base) await bumpSessionVersion(base.userId);
      cookieStore.delete("finance_user_id");
      cookieStore.delete("finance_impersonate_user_id");
      return NextResponse.json({ success: true });
    }

    // 6. FORGOT PASSWORD — issues a signed, expiring, single-use reset token
    //    and emails it. The token/link is NEVER returned to the caller:
    //    returning it would let anyone who knows an email take over the account.
    //    Same generic response whether or not the account exists (no enumeration).
    if (action === "forgot_password") {
      const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
      if (isRateLimited(`forgot:${ip}`, 3, 10 * 60 * 1000)) {
        return NextResponse.json({ error: "محاولات كثيرة جداً. حاول بعد 10 دقائق." }, { status: 429 });
      }

      const { email } = body;
      if (!email || typeof email !== "string" || !email.includes("@")) {
        return NextResponse.json({ error: "أدخل بريداً إلكترونياً صحيحاً" }, { status: 400 });
      }

      const cleanEmail = email.trim().toLowerCase();
      const existing = await getUserByEmail(cleanEmail).catch(() => null);
      if (existing && !existing.is_blocked) {
        try {
          const token = createPasswordResetToken(cleanEmail, existing.password || "");
          const resetUrl = `${getAppBaseUrl()}/reset-password?token=${encodeURIComponent(token)}`;
          await sendPasswordResetEmail(cleanEmail, resetUrl);
        } catch (e) {
          // Fail closed: no email, no token in the response — just log server-side.
          console.error(
            "Failed to issue password reset email:",
            e instanceof Error ? e.message : String(e)
          );
        }
      }
      return NextResponse.json({
        success: true,
        message: "لو البريد ده مسجل، هنبعتله رابط استعادة كلمة المرور.",
      });
    }

    // 7. RESET PASSWORD — consumes the signed token to set a new password.
    //    The token embeds a fingerprint of the password hash it was issued
    //    against, so it dies as soon as the password changes (single-use).
    if (action === "reset_password") {
      const { token, password } = body;
      if (!token || typeof token !== "string") {
        return NextResponse.json({ error: "الرابط غير صالح أو منتهي الصلاحية" }, { status: 400 });
      }
      if (
        typeof password !== "string" ||
        password.length < 6 ||
        password.length > 128 ||
        isWeakPassword(password)
      ) {
        return NextResponse.json(
          { error: "كلمة المرور ضعيفة — لازم 6 حروف على الأقل ومفيش كلمات مرور سهلة متوقعة" },
          { status: 400 }
        );
      }

      const parsed = parsePasswordResetToken(token);
      if (!parsed) {
        return NextResponse.json({ error: "الرابط غير صالح أو منتهي الصلاحية" }, { status: 400 });
      }

      const user = await getUserByEmail(parsed.email);
      if (!user || !passwordResetFingerprintMatches(parsed, user.password || "")) {
        return NextResponse.json({ error: "الرابط غير صالح أو منتهي الصلاحية" }, { status: 400 });
      }

      // Atomic consumption: a single conditional UPDATE changes the password
      // and bumps session_version only if the row still carries the exact
      // hash this token was verified against. Two concurrent requests with
      // the same token cannot both succeed — the loser matches 0 rows.
      let result;
      try {
        result = await consumePasswordReset(
          user.id,
          user.password || "",
          hashPassword(password),
          getSessionVersion(user)
        );
      } catch (e) {
        if (e instanceof SessionVersionColumnMissingError) {
          // Fail closed: without users.session_version a reset cannot
          // invalidate old sessions, so it must not proceed at all.
          console.error("Password reset refused: users.session_version migration not applied");
          return NextResponse.json(
            {
              error:
                "استعادة كلمة المرور موقوفة مؤقتاً لأن قاعدة البيانات تحتاج تحديثاً أولاً (users.session_version). طبّق supabase_schema.sql المُحدّث ثم حاول مرة أخرى — كلمة مرورك الحالية لم تتغير.",
            },
            { status: 503 }
          );
        }
        throw e;
      }
      if (!result.consumed) {
        return NextResponse.json({ error: "الرابط غير صالح أو منتهي الصلاحية" }, { status: 400 });
      }
      const cookieVersion = result.sessionVersion;

      cookieStore.set("finance_user_id", signValue(formatSessionCookieValue(user.id, cookieVersion)), {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: true,
        maxAge: 60 * 60 * 24 * 30,
      });
      cookieStore.delete("finance_impersonate_user_id");

      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "إجراء غير معروف" }, { status: 400 });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Error performing auth action";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}