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
export interface StoreError {
  code?: string;
  message?: string;
}

export interface CasResult {
  consumed: boolean;
  sessionVersion: number;
}

/** Minimal structural slice of the Supabase query builder used for the CAS update. */
export interface CasBuilder {
  eq(column: string, value: unknown): CasBuilder;
  select(columns: string): CasBuilder;
  maybeSingle(): Promise<{ data: { id: number } | null; error: StoreError | null }>;
}
export interface CasClient {
  from(table: string): { update(payload: Record<string, unknown>): CasBuilder };
}

export function isMissingColumnError(error: StoreError | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  if (code === "42703" || code === "PGRST204") return true;
  const msg = String(error.message || "").toLowerCase();
  return (
    msg.includes("session_version") &&
    (msg.includes("column") || msg.includes("schema cache") || msg.includes("does not exist"))
  );
}

/**
 * Atomically consume a password reset: ONE conditional UPDATE that changes
 * the password hash, bumps session_version, and only matches while the row
 * still carries the exact password hash (and session version) the reset
 * token was verified against.
 *
 * Two concurrent requests with the same token both pass the fingerprint
 * check in app code, but only the first UPDATE matches — the second finds
 * the hash already changed and consumes nothing. This closes the
 * check-then-act race that a read-verify-write sequence cannot.
 *
 * Pre-migration fallback (no session_version column yet): same CAS on the
 * password hash alone, without the version bump.
 */
export async function consumePasswordReset(
  userId: number,
  expectedCurrentHash: string,
  newHash: string,
  expectedSessionVersion: number,
  db?: CasClient
): Promise<CasResult> {
  const client = (db ?? requireSupabase()) as unknown as CasClient;
  const nextVersion = expectedSessionVersion + 1;

  const attempt = await client
    .from("users")
    .update({ password: newHash, session_version: nextVersion })
    .eq("id", userId)
    .eq("password", expectedCurrentHash)
    .eq("session_version", expectedSessionVersion)
    .select("id")
    .maybeSingle();

  if (!attempt.error) {
    return { consumed: Boolean(attempt.data), sessionVersion: attempt.data ? nextVersion : expectedSessionVersion };
  }
  if (!isMissingColumnError(attempt.error)) throw attempt.error;

  const fallback = await client
    .from("users")
    .update({ password: newHash })
    .eq("id", userId)
    .eq("password", expectedCurrentHash)
    .select("id")
    .maybeSingle();
  if (fallback.error) throw fallback.error;
  return { consumed: Boolean(fallback.data), sessionVersion: expectedSessionVersion };
}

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
