/**
 * Transactional email via the Resend HTTP API (no SDK dependency).
 *
 * Required env (server-side only):
 * - RESEND_API_KEY
 * - PASSWORD_RESET_FROM   e.g. "Sahby <no-reply@sahby.app>" (domain must be
 *                          verified in Resend)
 * - NEXT_PUBLIC_SITE_URL  e.g. https://sahby.app (used to build absolute links)
 *
 * Fail-closed behaviour: when email is not configured we NEVER return the
 * reset link to the caller and NEVER write it (or the token) to any log —
 * in any environment. The email simply isn't sent; configure Resend to
 * deliver it. (For local testing use a Resend test-mode key / a catch-all
 * inbox you control.)
 */

export function getAppBaseUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.APP_URL ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "") ||
    "http://localhost:3000";
  return raw.replace(/\/+$/, "");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Mask an email for logs: keep only the first local char and the domain. */
export function maskEmailForLog(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return "***";
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

export async function sendPasswordResetEmail(to: string, resetUrl: string): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY || "";
  const from = process.env.PASSWORD_RESET_FROM || "";

  if (!apiKey || !from) {
    // Deliberately no resetUrl/token — and not even the full email — in logs.
    console.error(
      `Password reset email NOT sent for ${maskEmailForLog(to)}: RESEND_API_KEY / PASSWORD_RESET_FROM are not configured`
    );
    return false;
  }

  const subject = "استعادة كلمة المرور في صحبي";
  const text =
    `طلبت استعادة كلمة المرور في صحبي.\n\n` +
    `افتح الرابط التالي لتعيين كلمة مرور جديدة (صالح لمدة ساعتين):\n${resetUrl}\n\n` +
    `لو ما طلبتش ده، تجاهل الرسالة دي — كلمة مرورك مش هتتغير.\n`;
  const html =
    `<div dir="rtl" style="font-family:sans-serif">` +
    `<h2>استعادة كلمة المرور في صحبي</h2>` +
    `<p>طلبت استعادة كلمة المرور. افتح الرابط التالي لتعيين كلمة مرور جديدة (صالح لمدة ساعتين):</p>` +
    `<p><a href="${escapeHtml(resetUrl)}">تعيين كلمة مرور جديدة</a></p>` +
    `<p>لو ما طلبتش ده، تجاهل الرسالة دي — كلمة مرورك مش هتتغير.</p>` +
    `</div>`;

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
    });
    if (!res.ok) {
      console.error(`Password reset email failed (Resend HTTP ${res.status})`);
      return false;
    }
    return true;
  } catch (error) {
    console.error(
      "Password reset email failed:",
      error instanceof Error ? error.message : String(error)
    );
    return false;
  }
}
