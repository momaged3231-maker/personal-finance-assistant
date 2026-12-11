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
  assert.equal(schema.includes("ADD COLUMN IF NOT EXISTS session_version"), true);
  assert.equal(schema.includes("ALTER COLUMN password DROP DEFAULT"), true);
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

test("seed template exists, is placeholder-only, and documents hash generation", () => {
  const seedPath = join(root, "supabase/seed.example.sql");
  assert.equal(existsSync(seedPath), true);
  const seed = readFileSync(seedPath, "utf8");
  assert.equal(seed.includes("PASTE_GENERATED_SCRYPT_HASH_HERE"), true);
  assert.equal(seed.includes("scrypt$"), true);
  assert.equal(seed.includes("admin123"), false);
});
