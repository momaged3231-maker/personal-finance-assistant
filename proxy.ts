import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { verifyValue } from "@/lib/cookie-sign";
import { parseMobileAccessPayload } from "@/lib/session";

// Mobile (Capacitor) API origins — exact-match allowlist only. CORS here is
// transport plumbing, NOT authentication: every API route still verifies
// the Bearer token + session_version server-side (lib/auth.ts).
const MOBILE_CORS_ORIGINS = new Set(["https://localhost", "http://localhost", "capacitor://localhost"]);

function applyMobileCors(res: NextResponse, origin: string): void {
  res.headers.set("Access-Control-Allow-Origin", origin);
  res.headers.set("Vary", "Origin");
  res.headers.set("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.headers.set("Access-Control-Allow-Headers", "Authorization,Content-Type,x-device-id");
  res.headers.set("Access-Control-Max-Age", "86400");
}

/**
 * Apply a baseline of security headers to every response.
 * CSP intentionally omitted: Next injects inline scripts, so a strict CSP
 * would need nonce plumbing — tracked separately if a stricter policy is wanted.
 */
function secure(res: NextResponse, request: NextRequest): NextResponse {
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  // microphone=(self): the assistant's voice input is a same-origin feature.
  // microphone=() here made every getUserMedia/SpeechRecognition call fail
  // instantly ("Permissions policy violation: microphone is not allowed in
  // this document") regardless of the browser's own site permission — the
  // site permission toggle could be ON while the mic still refused to work.
  // camera stays locked (receipt capture uses a file input, not getUserMedia).
  res.headers.set("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
  res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  if (request.nextUrl.protocol === "https:") {
    res.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  return res;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Mobile preflight (Capacitor origin → Vercel API). Exact-origin only;
  // no credentials are involved (Bearer tokens, not cookies, cross-origin).
  const requestOrigin = request.headers.get("origin") || "";
  const corsOrigin = MOBILE_CORS_ORIGINS.has(requestOrigin) ? requestOrigin : null;
  if (corsOrigin && pathname.startsWith("/api/") && request.method === "OPTIONS") {
    const res = new NextResponse(null, { status: 204 });
    applyMobileCors(res, corsOrigin);
    return secure(res, request);
  }

  // 1. Skip Next.js internal files, static assets, and favicon
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/api/supabase") ||
    pathname.startsWith("/api/ai/test") ||
    pathname === "/favicon.ico" ||
    pathname.includes(".")
  ) {
    return secure(NextResponse.next(), request);
  }

  // Legacy admin panel removed (simplification): /admin -> /super-admin.
  // The Super Admin console absorbed its live features (custom subscription
  // editor, blocked-device management); the rest was duplicated or dead
  // (migrate_to_supabase/reset_data actions no longer exist in the API).
  if (pathname === "/admin") {
    return secure(NextResponse.redirect(new URL("/super-admin", request.url)), request);
  }

  // 2. Check for active tenant auth cookie (or impersonation cookie).
  //    Values are HMAC-signed so a cookie can't be forged to impersonate an admin.
  const userIdCookie = request.cookies.get("finance_user_id")?.value;
  const impersonateCookie = request.cookies.get("finance_impersonate_user_id")?.value;
  // Mobile Bearer (signature + expiry checked here; session_version and
  // standing are enforced per-route by requireActiveUser, like cookies).
  const bearerHeader = request.headers.get("authorization") || "";
  const bearerPayload = bearerHeader.toLowerCase().startsWith("bearer ")
    ? parseMobileAccessPayload(verifyValue(bearerHeader.slice(7).trim()))
    : null;
  const isAuthenticated = Boolean(verifyValue(userIdCookie) || verifyValue(impersonateCookie) || bearerPayload);

  // 3. Define public routes
  const isPublicRoute =
    pathname === "/" ||
    pathname === "/landing" ||
    pathname === "/login" ||
    pathname === "/signup" ||
    pathname === "/reset-password" ||
    pathname === "/privacy" ||
    pathname === "/terms" ||
    pathname === "/offline" ||
    pathname.startsWith("/google") ||
    pathname.startsWith("/api/auth") ||
    pathname === "/api/push/vapid" ||
    pathname.startsWith("/api/cron") ||
    pathname.startsWith("/api/marketing");

  // 4. Redirect unauthenticated users away from protected routes.
  //    Root (/) is public: its page renders the landing for guests.
  if (!isAuthenticated && !isPublicRoute) {
    if (pathname.startsWith("/api/")) {
      const res = secure(
        NextResponse.json(
          { error: "غير مصرح - يرجى تسجيل الدخول أولاً", unauthenticated: true },
          { status: 401 }
        ),
        request
      );
      if (corsOrigin) applyMobileCors(res, corsOrigin);
      return res;
    }
    const landingUrl = new URL("/", request.url);
    return secure(NextResponse.redirect(landingUrl), request);
  }

  // 5. If authenticated user visits login, signup, or landing, send them to dashboard
  if (isAuthenticated && (pathname === "/login" || pathname === "/signup" || pathname === "/landing")) {
    const dashboardUrl = new URL("/", request.url);
    return secure(NextResponse.redirect(dashboardUrl), request);
  }

  const finalRes = secure(NextResponse.next(), request);
  if (corsOrigin && pathname.startsWith("/api/")) applyMobileCors(finalRes, corsOrigin);
  return finalRes;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     */
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};