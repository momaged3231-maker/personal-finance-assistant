import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("F4: updateGamEya reads paid_amount scoped by user_id (no cross-tenant read)", () => {
  const finance = read("lib/finance.ts");
  const idx = finance.indexOf("export async function updateGamEya");
  assert.ok(idx >= 0);
  const body = finance.slice(idx, idx + 2600);
  assert.equal(
    body.includes('.select("paid_amount").eq("id", id).eq("user_id", uid)'),
    true,
    "updateGamEya paid_amount read must be tenant-scoped"
  );
});
