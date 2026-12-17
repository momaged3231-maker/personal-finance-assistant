import test from "node:test";
import assert from "node:assert/strict";

import { singleFlight } from "../apps/mobile/src/lib/offlineQueue";

test("single-flight: concurrent refreshes share ONE in-flight promise", async () => {
  let calls = 0;
  const holder: { current: Promise<string | null> | null } = { current: null };
  const run = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 25));
    return "token-1";
  };
  const results = await Promise.all([
    singleFlight(run, holder),
    singleFlight(run, holder),
    singleFlight(run, holder),
    singleFlight(run, holder),
    singleFlight(run, holder),
  ]);
  assert.equal(calls, 1, "refresh executed exactly once for 5 concurrent callers");
  assert.deepEqual(results, ["token-1", "token-1", "token-1", "token-1", "token-1"]);
  assert.equal(holder.current, null, "holder cleared after completion");

  // After completion a new call runs fresh.
  const again = await singleFlight(run, holder);
  assert.equal(again, "token-1");
  assert.equal(calls, 2);
});
