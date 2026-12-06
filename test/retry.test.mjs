import test from "node:test";
import assert from "node:assert/strict";
import { withRetry, isFatalError } from "../public/js/modules/retry.js";

const fast = { baseMs: 1, maxMs: 2, random: () => 0.5 };

test("returns the first success", async () => {
  assert.equal(await withRetry(async () => 42, fast), 42);
});

test("retries transient failures until success", async () => {
  let calls = 0;
  const v = await withRetry(async () => { if (++calls < 3) throw new Error("socket hang up"); return "ok"; }, fast);
  assert.equal(v, "ok");
  assert.equal(calls, 3);
});

test("does not retry fatal errors", async () => {
  let calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw new Error("GRACE_EXPIRED"); }, fast), /GRACE_EXPIRED/);
  assert.equal(calls, 1);
});

test("gives up after the time budget with the last error", async () => {
  let calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw new Error("down"); }, { ...fast, timeoutMs: 30 }), /down/);
  assert.ok(calls > 1);
});

test("can be cancelled", async () => {
  const token = { cancelled: false };
  let calls = 0;
  await assert.rejects(withRetry(async () => { if (++calls === 2) token.cancelled = true; throw new Error("down"); }, { ...fast, token, timeoutMs: 5000 }));
  assert.equal(calls, 2);
});

test("reports attempts", async () => {
  const seen = [];
  await withRetry(async (n) => { if (n < 2) throw new Error("x"); }, { ...fast, onAttempt: (n) => seen.push(n) });
  assert.deepEqual(seen, [1, 2]);
});

test("classifies errors", () => {
  assert.equal(isFatalError(new Error("INSUFFICIENT_COINS")), true);
  assert.equal(isFatalError({ code: 4212, message: "x" }), true);
  assert.equal(isFatalError(new Error('room "abc" not found')), true);
  assert.equal(isFatalError(new Error("timeout")), false);
});
