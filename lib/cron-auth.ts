import { timingSafeEqual } from "crypto";

/**
 * Cron authorization: fail closed.
 * - `CRON_SECRET` MUST be configured; without it nothing is authorized
 *   (the previous `x-vercel-cron: 1` header fallback was forgeable by anyone).
 * - Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` automatically
 *   when the env var exists in the Vercel project settings.
 */
export function isCronAuthorized(authorizationHeader: string | null | undefined, cronSecret: string | undefined): boolean {
  if (!cronSecret) return false;
  const expected = `Bearer ${cronSecret}`;
  const actual = authorizationHeader || "";
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
