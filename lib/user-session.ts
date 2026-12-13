import { requireSupabase } from "./supabase";
import { UserRecord } from "./types";

/**
 * Server-side user/session-version helpers WITHOUT next/headers.
 *
 * Kept separate from lib/auth.ts on purpose: lib/finance.ts and lib/ai.ts are
 * imported (for pure helpers) by client components, so they must never pull
 * in `next/headers`. Anything here depends only on Supabase + types.
 */

/**
 * Fail-closed tenant guard: every tenant-owned data function must receive an
 * explicit, valid userId from the session. Anything else is a programming
 * error and throws BEFORE any query runs — never fall back to user 1 or to
 * unscoped queries.
 */
export function requireTenantUserId(userId: number | undefined | null, context = "tenant-owned operation"): number {
  if (typeof userId !== "number" || !Number.isSafeInteger(userId) || userId <= 0) {
    throw new RangeError(`${context} requires a valid userId (tenant scope); refusing to run unscoped`);
  }
  return userId;
}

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
 * Thrown when a password reset is attempted against a database that has not
 * applied the `users.session_version` migration yet. Callers must surface a
 * clear "run the migration first" error — they must NEVER fall back to a
 * password-only update, because without the version bump every previously
 * issued session cookie would remain valid after the reset.
 */
export class SessionVersionColumnMissingError extends Error {
  readonly code = "SESSION_VERSION_COLUMN_MISSING" as const;
  constructor() {
    super(
      "users.session_version column is missing — apply the updated supabase_schema.sql before allowing password resets"
    );
    this.name = "SessionVersionColumnMissingError";
  }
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
 * Fail-closed on pre-migration databases: if `session_version` does not
 * exist, this throws SessionVersionColumnMissingError and changes NOTHING
 * (no weaker password-only path — old sessions must never survive a reset).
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

  if (attempt.error) {
    if (isMissingColumnError(attempt.error)) {
      throw new SessionVersionColumnMissingError();
    }
    throw attempt.error;
  }
  return { consumed: Boolean(attempt.data), sessionVersion: attempt.data ? nextVersion : expectedSessionVersion };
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
