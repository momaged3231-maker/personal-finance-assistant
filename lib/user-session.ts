import { requireSupabase } from "./supabase";
import { UserRecord } from "./types";

/**
 * Server-side user/session-version helpers WITHOUT next/headers.
 *
 * Kept separate from lib/auth.ts on purpose: lib/finance.ts and lib/ai.ts are
 * imported (for pure helpers) by client components, so they must never pull
 * in `next/headers`. Anything here depends only on Supabase + types.
 */

export function getSessionVersion(
  user: Pick<UserRecord, "session_version"> | null | undefined
): number {
  const v = user?.session_version;
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : 0;
}

export async function getUserRecordById(id: number): Promise<UserRecord | null> {
  const client = requireSupabase();
  const { data, error } = await client.from("users").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return (data as UserRecord) || null;
}

/**
 * Invalidate every outstanding cookie for a user by bumping session_version.
 * Tolerates databases where the column has not been migrated yet (pre-P0.6):
 * logs a warning and continues instead of breaking the calling flow.
 */
export async function bumpSessionVersion(userId: number): Promise<number | null> {
  try {
    const client = requireSupabase();
    const current = await getUserRecordById(userId);
    const next = getSessionVersion(current) + 1;
    const { error } = await client.from("users").update({ session_version: next }).eq("id", userId);
    if (error) throw error;
    return next;
  } catch (e) {
    console.error(
      "bumpSessionVersion failed (is users.session_version migrated?):",
      e instanceof Error ? e.message : String(e)
    );
    return null;
  }
}
