// Central API base for the mobile build (Gate 0/1). All requests go to the
// existing Next.js backend on Vercel — the APK contains no server secrets
// and no financial logic. Override per-environment via VITE_API_BASE_URL.
const envBase =
  ((import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_API_BASE_URL as string | undefined) || "";
export const API_BASE_URL = (envBase || "https://ai-assistant-six-rose.vercel.app").replace(/\/+$/, "");
