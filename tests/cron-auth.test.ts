import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { isCronAuthorized } from "../lib/cron-auth";

const SECRET = "test-cron-secret";

test("correct bearer token is authorized", () => {
  assert.equal(isCronAuthorized(`Bearer ${SECRET}`, SECRET), true);
});

test("wrong / missing token is rejected", () => {
  assert.equal(isCronAuthorized("Bearer wrong", SECRET), false);
  assert.equal(isCronAuthorized("", SECRET), false);
  assert.equal(isCronAuthorized(null, SECRET), false);
  assert.equal(isCronAuthorized(undefined, SECRET), false);
  assert.equal(isCronAuthorized(SECRET, SECRET), false); // missing Bearer prefix
});

test("fail closed: no CRON_SECRET configured means nothing is authorized", () => {
  assert.equal(isCronAuthorized(`Bearer ${SECRET}`, undefined), false);
  assert.equal(isCronAuthorized(`Bearer ${SECRET}`, ""), false);
  assert.equal(isCronAuthorized("1", undefined), false);
});

test("regression: cron route has no forgeable header fallback", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const src = readFileSync(join(root, "app/api/cron/bills/route.ts"), "utf8");
  assert.equal(src.includes("x-vercel-cron"), false);
  assert.equal(src.includes("isCronAuthorized"), true);
});
