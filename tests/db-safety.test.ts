import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const schema = readFileSync(join(root, "supabase_schema.sql"), "utf8");

test("schema contains no default/demo credentials", () => {
  assert.equal(schema.includes("admin123"), false);
  assert.equal(schema.includes("123456"), false);
  assert.equal(schema.includes("admin@fintech.eg"), false);
  assert.equal(schema.includes("DEFAULT '123456'"), false);
});

test("schema requires explicit password hashes and tracks session_version", () => {
  assert.equal(schema.includes("session_version BIGINT NOT NULL DEFAULT 0"), true);
  assert.equal(schema.includes("ALTER COLUMN password DROP DEFAULT"), true);
});

test("session_version migration is sentinel-guarded and covers previously-migrated DBs", () => {
  // Independent sentinel — NOT mere column existence (a DB that ran the
  // previous schema revision already has the column at DEFAULT 0).
  assert.equal(schema.includes("session_version_migration_v1_applied"), true);
  assert.equal(schema.includes("information_schema.columns"), true);
  assert.equal(schema.includes("column_name = 'session_version'"), true);
  // Only version-0 rows are raised; legitimate bumps (>0) are preserved.
  assert.equal(schema.includes("UPDATE public.users SET session_version = 1 WHERE session_version = 0"), true);
  // No unconditional bump / unconditional add may return.
  assert.equal(schema.includes("UPDATE public.users SET session_version = 1;"), false);
  assert.equal(schema.includes("ADD COLUMN IF NOT EXISTS session_version"), false);
});

test("schema enforces positive amounts at the database level", () => {
  for (const name of [
    "transactions_amount_positive",
    "debts_amount_positive",
    "debts_paid_nonnegative",
    "savings_goals_target_positive",
    "category_budgets_limit_positive",
    "recurring_bills_amount_positive",
    "subscription_requests_amount_positive",
  ]) {
    assert.equal(schema.includes(name), true, name);
  }
  assert.equal(schema.includes("CHECK (amount > 0)"), true);
});

test("existing-database constraints are NOT VALID (apply never fails on legacy rows)", () => {
  for (const name of [
    "transactions_amount_positive",
    "debts_amount_positive",
    "savings_goals_target_positive",
    "category_budgets_limit_positive",
    "recurring_bills_amount_positive",
    "subscription_requests_amount_positive",
  ]) {
    assert.equal(schema.includes(`ADD CONSTRAINT ${name}`), true, name);
  }
  assert.equal(schema.includes("CHECK (amount > 0) NOT VALID"), true);
  assert.equal(schema.includes("CHECK (amount_paid > 0) NOT VALID"), true);
});

test("data-audit queries are read-only SELECTs", () => {
  const audit = readFileSync(join(root, "docs/data-audit.sql"), "utf8");
  // Strip whole-line comments FIRST (the header/VALIDATE examples contain
  // semicolons that would otherwise split into bogus statements).
  const codeOnly = audit
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  const statements = codeOnly.split(";").map((s) => s.trim()).filter(Boolean);
  assert.ok(statements.length >= 4, "expected the audit SELECTs to be present");
  for (const stmt of statements) {
    assert.match(stmt, /^SELECT\b/i, stmt.slice(0, 60));
  }
  // VALIDATE steps are documented (commented) for the post-cleanup phase.
  assert.equal(audit.includes("VALIDATE CONSTRAINT"), true);
});

test("F1: Data-API grants locked down at end of schema + view is security_invoker", () => {
  assert.equal(schema.includes("security_invoker = true"), true);
  assert.equal(schema.includes("ALTER VIEW public.account_balances SET (security_invoker = true)"), true);
  assert.equal(schema.includes("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated"), true);
  assert.equal(schema.includes("REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated"), true);
  assert.equal(schema.includes("ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated"), true);
  assert.equal(schema.includes("ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated"), true);
  // The lockdown must come AFTER the last table/view creation in the file.
  const lockdownIdx = schema.indexOf("Final grant lockdown");
  const lastCreateIdx = schema.lastIndexOf("CREATE TABLE IF NOT EXISTS");
  assert.ok(lockdownIdx > lastCreateIdx, "grant lockdown must follow all object creation");
});

test("seed template exists, is placeholder-only, and documents hash generation", () => {
  const seedPath = join(root, "supabase/seed.example.sql");
  assert.equal(existsSync(seedPath), true);
  const seed = readFileSync(seedPath, "utf8");
  assert.equal(seed.includes("PASTE_GENERATED_SCRYPT_HASH_HERE"), true);
  assert.equal(seed.includes("scrypt$"), true);
  assert.equal(seed.includes("admin123"), false);
});
