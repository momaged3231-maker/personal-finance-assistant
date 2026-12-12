import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  consumePasswordReset,
  isMissingColumnError,
  SessionVersionColumnMissingError,
  type CasBuilder,
  type CasClient,
} from "../lib/user-session";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

interface FakeRow {
  id: number;
  password: string;
  session_version: number;
}

/**
 * In-memory fake of the exact Supabase chain consumePasswordReset uses.
 * maybeSingle() applies the UPDATE only if every eq() predicate matches —
 * mirroring Postgres UPDATE ... WHERE semantics that make the CAS atomic.
 */
class FakeBuilder implements CasBuilder {
  private predicates = new Map<string, unknown>();
  constructor(
    private row: FakeRow,
    private payload: Record<string, unknown>,
    private opts: { columnMissing?: boolean }
  ) {}
  eq(column: string, value: unknown): CasBuilder {
    this.predicates.set(column, value);
    return this;
  }
  select(): CasBuilder {
    return this;
  }
  async maybeSingle() {
    const touchesVersion =
      "session_version" in this.payload || this.predicates.has("session_version");
    if (this.opts.columnMissing && touchesVersion) {
      return { data: null, error: { code: "42703", message: "column users.session_version does not exist" } };
    }
    for (const [column, value] of this.predicates) {
      if ((this.row as unknown as Record<string, unknown>)[column] !== value) {
        return { data: null, error: null }; // 0 rows matched — lost the race
      }
    }
    Object.assign(this.row, this.payload);
    return { data: { id: this.row.id }, error: null };
  }
}

function fakeDb(row: FakeRow, opts: { columnMissing?: boolean } = {}): CasClient {
  return {
    from() {
      return {
        update(payload: Record<string, unknown>) {
          return new FakeBuilder(row, payload, opts);
        },
      };
    },
  };
}

const OLD = "scrypt$old$hash";
const NEW1 = "scrypt$new1$hash";
const NEW2 = "scrypt$new2$hash";

test("single reset consumes token, changes password and bumps version atomically", async () => {
  const row: FakeRow = { id: 7, password: OLD, session_version: 2 };
  const res = await consumePasswordReset(7, OLD, NEW1, 2, fakeDb(row));
  assert.deepEqual(res, { consumed: true, sessionVersion: 3 });
  assert.equal(row.password, NEW1);
  assert.equal(row.session_version, 3);
});

test("concurrent duplicate reset loses: only one request consumes the token (blocker regression)", async () => {
  const row: FakeRow = { id: 7, password: OLD, session_version: 2 };
  const db = fakeDb(row);
  // Both requests verified the same token against OLD before either writes.
  const first = await consumePasswordReset(7, OLD, NEW1, 2, db);
  const second = await consumePasswordReset(7, OLD, NEW2, 2, db);
  assert.equal(first.consumed, true);
  assert.equal(second.consumed, false);
  assert.equal(row.password, NEW1); // loser's password never lands
  assert.equal(row.session_version, 3); // bumped exactly once
});

test("reset against an already-changed password consumes nothing", async () => {
  const row: FakeRow = { id: 7, password: "scrypt$someone-else$hash", session_version: 5 };
  const res = await consumePasswordReset(7, OLD, NEW1, 5, fakeDb(row));
  assert.equal(res.consumed, false);
  assert.equal(row.password, "scrypt$someone-else$hash");
});

test("pre-migration database (no session_version column): reset is REFUSED, nothing changes (blocker regression)", async () => {
  const row: FakeRow = { id: 7, password: OLD, session_version: 0 };
  const db = fakeDb(row, { columnMissing: true });
  await assert.rejects(
    consumePasswordReset(7, OLD, NEW1, 0, db),
    (e: unknown) => e instanceof SessionVersionColumnMissingError
  );
  // Fail closed: password unchanged, so no weaker path lets old sessions live.
  assert.equal(row.password, OLD);
  assert.equal(row.session_version, 0);
});

test("isMissingColumnError classification", () => {
  assert.equal(isMissingColumnError(null), false);
  assert.equal(isMissingColumnError(undefined), false);
  assert.equal(isMissingColumnError({ code: "42703" }), true);
  assert.equal(isMissingColumnError({ code: "PGRST204" }), true);
  assert.equal(isMissingColumnError({ message: "Could not find the 'session_version' column of 'users' in the schema cache" }), true);
  assert.equal(isMissingColumnError({ code: "23505", message: "duplicate key" }), false);
});

test("regression: reset route consumes atomically, no unconditional password update remains", () => {
  const route = readFileSync(join(root, "app/api/auth/route.ts"), "utf8");
  assert.equal(route.includes("consumePasswordReset"), true);
  // Scope to the reset_password handler: the same update shape legitimately
  // exists in the login lazy-migration path earlier in this file.
  const resetIdx = route.indexOf('action === "reset_password"');
  assert.ok(resetIdx >= 0);
  const resetBlock = route.slice(resetIdx);
  assert.equal(resetBlock.includes("consumePasswordReset("), true);
  assert.equal(resetBlock.includes('update({ password: hashPassword(password) })'), false);
  const lib = readFileSync(join(root, "lib/user-session.ts"), "utf8");
  assert.equal(lib.includes('eq("password", expectedCurrentHash)'), true);
  assert.equal(lib.includes("session_version: nextVersion"), true);
  assert.equal(lib.includes("SessionVersionColumnMissingError"), true);
  assert.equal(route.includes("SessionVersionColumnMissingError"), true);
});
