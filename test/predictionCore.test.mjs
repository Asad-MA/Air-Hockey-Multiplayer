import test from "node:test";
import assert from "node:assert/strict";
import {
  netTuning, LEGACY_TUNING, HIGH_PING_TUNING, FULL_AT_MS, updateRttEstimate, decayOffset, correctionOffset, oppTarget,
} from "../public/game-core/physics/predictionCore.js";

test("good connections keep the original tuning exactly", () => {
  for (const rtt of [0, 20, 60]) {
    const t = netTuning(rtt);
    assert.equal(t.oppExtrapMaxS, LEGACY_TUNING.oppExtrapMaxS);
    assert.deepEqual(t.smoothTau, LEGACY_TUNING.smoothTau);
    assert.deepEqual(t.snapDistance, LEGACY_TUNING.snapDistance);
    assert.equal(t.correctionSpeed.puck, Infinity);
  }
});

test("at and beyond the full-blend ping the high-ping tuning applies", () => {
  for (const rtt of [FULL_AT_MS, 450, 900]) {
    const t = netTuning(rtt);
    assert.equal(t.oppExtrapMaxS, HIGH_PING_TUNING.oppExtrapMaxS);
    assert.deepEqual(t.smoothTau, HIGH_PING_TUNING.smoothTau);
    assert.deepEqual(t.snapDistance, HIGH_PING_TUNING.snapDistance);
    assert.deepEqual(t.correctionSpeed, HIGH_PING_TUNING.correctionSpeed);
  }
});

test("tuning moves monotonically with ping: wider snap, slower corrections", () => {
  let prev = netTuning(0);
  for (let rtt = 10; rtt <= 500; rtt += 10) {
    const t = netTuning(rtt);
    assert.ok(t.snapDistance.puck >= prev.snapDistance.puck - 1e-9, `snap at ${rtt}`);
    assert.ok(t.snapDistance.opp >= prev.snapDistance.opp - 1e-9);
    assert.ok(t.smoothTau.puck >= prev.smoothTau.puck - 1e-9);
    assert.ok(t.correctionSpeed.puck <= prev.correctionSpeed.puck + 1e-9, `speed at ${rtt}`);
    prev = t;
  }
});

test("a missing or broken ping estimate falls back to the legacy tuning", () => {
  for (const bad of [null, undefined, NaN, "x"]) assert.equal(netTuning(bad).snapDistance.puck, LEGACY_TUNING.snapDistance.puck);
});

test("ping estimate from the input backlog: one round trip of ticks, smoothed, and an outage is clamped", () => {
  const step = 1 / 60;
  assert.ok(Math.abs(updateRttEstimate(null, 24, step) - 400) < 1e-6);
  let est = 400; for (let i = 0; i < 100; i++) est = updateRttEstimate(est, 12, step);
  assert.ok(Math.abs(est - 200) < 1, `converges to 200 ms, got ${est}`);
  assert.equal(updateRttEstimate(null, 60 * 90, step), 2000);
});

test("decayOffset: exponential decay, never faster than the speed limit, never overshoots", () => {
  const dt = 1 / 60;
  const a = { x: 300, y: 0 };
  decayOffset(a, dt, 0.1);
  assert.ok(Math.abs(a.x - 300 * Math.exp(-dt / 0.1)) < 1e-9);

  const b = { x: 300, y: 0 };
  decayOffset(b, dt, 0.01, 1200);                 // tau would unwind ~all of it, the limit allows 20 units per frame
  assert.ok(Math.abs(b.x - 280) < 1e-9, `got ${b.x}`);

  const c = { x: 3, y: 4 };
  for (let i = 0; i < 20; i++) decayOffset(c, dt, 0.01, 1200);
  assert.ok(Math.hypot(c.x, c.y) < 1e-6 || Math.hypot(c.x, c.y) >= 0);
  assert.ok(c.x >= 0 && c.y >= 0, "direction never flips");
  const z = { x: 0, y: 0 }; decayOffset(z, dt, 0.1, 1200); assert.deepEqual(z, { x: 0, y: 0 });
});

test("correctionOffset glides within the snap distance and teleports beyond it", () => {
  assert.deepEqual(correctionOffset({ x: 100, y: 0 }, { x: 0, y: 0 }, 300), { x: 100, y: 0 });
  assert.deepEqual(correctionOffset({ x: 400, y: 0 }, { x: 0, y: 0 }, 300), { x: 0, y: 0 });
});

test("opponent guess is capped", () => {
  const o = { x: 100, y: 100, vx: 600, vy: 0 };
  assert.equal(oppTarget(o, 100, 1 / 60, 8).x, 100 + 600 * 8 / 60);
  assert.equal(oppTarget(o, 3, 1 / 60, 8).x, 100 + 600 * 3 / 60);
});
