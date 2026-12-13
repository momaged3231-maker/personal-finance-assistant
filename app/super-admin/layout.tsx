import { redirect } from "next/navigation";
import { getBaseSession, getImpersonationSession, getSessionVersion, getUserById } from "@/lib/auth";
import { sessionVersionMatches } from "@/lib/session";
import { evaluatePlatformAccess } from "@/lib/subscription";

/**
 * Server-side gate for the Super Admin control center. The page itself is a
 * client component, but entry is refused here — before any admin API is
 * called — unless the base session is a valid, non-impersonating platform
 * session in good standing. Every API call re-checks server-side anyway.
 */
export default async function SuperAdminLayout({ children }: { children: React.ReactNode }) {
  const base = await getBaseSession();
  if (!base) redirect("/");
  const impersonate = await getImpersonationSession();
  const user = await getUserById(base.userId).catch(() => null);
  const allowed = evaluatePlatformAccess(user, "admin_read", {
    isImpersonating: Boolean(impersonate),
    sessionVersionValid: sessionVersionMatches(base.version, getSessionVersion(user)),
  });
  if (!allowed) redirect("/");
  return <>{children}</>;
}
