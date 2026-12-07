import test from "node:test";
import assert from "node:assert/strict";
import { lightningPath, coinBurstCount, formatCoins, payoutFor, quadBezier, nearestWall, seededRandom } from "../public/game-core/utils/fxMath.js";

test("lightning path plugs in exactly at both end points and has segments+1 points", () => {
  const pts = lightningPath(10, 20, 110, 220, { segments: 8, jitter: 12, rng: seededRandom(7) });
  assert.equal(pts.length, 9);
  assert.deepEqual(pts[0], { x: 10, y: 20 });
  assert.ok(Math.abs(pts[8].x - 110) < 1e-9 && Math.abs(pts[8].y - 220) < 1e-9);
});

test("lightning offset never exceeds the jitter and is deterministic for a seed", () => {
  const a = lightningPath(0, 0, 100, 0, { segments: 10, jitter: 9, rng: seededRandom(3) });
  const b = lightningPath(0, 0, 100, 0, { segments: 10, jitter: 9, rng: seededRandom(3) });
  assert.deepEqual(a, b);
  for (const p of a) assert.ok(Math.abs(p.y) <= 9 + 1e-9);
});

test("lightning copes with a zero-length bolt", () => {
  const pts = lightningPath(5, 5, 5, 5, { segments: 4, rng: seededRandom(1) });
  assert.equal(pts.length, 5);
  for (const p of pts) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
});

test("coin burst count is clamped", () => {
  assert.equal(coinBurstCount(0), 0);
  assert.equal(coinBurstCount(-5), 0);
  assert.equal(coinBurstCount(NaN), 0);
  assert.equal(coinBurstCount(10), 5);
  assert.equal(coinBurstCount(200), 10);
  assert.equal(coinBurstCount(100000), 14);
});

test("coin formatting", () => {
  assert.equal(formatCoins(1200), "1,200");
  assert.equal(formatCoins(400, { signed: true }), "+400");
  assert.equal(formatCoins(-200, { signed: true }), "-200");
  assert.equal(formatCoins(0, { signed: true }), "0");
  assert.equal(formatCoins(undefined), "0");
});

test("payout mirrors server settlement", () => {
  const stake = { entryFee: 200, reward: 400 };
  assert.equal(payoutFor("win", stake), 400);
  assert.equal(payoutFor("lose", stake), -200);
  assert.equal(payoutFor("draw", stake), 0);
  assert.equal(payoutFor("win"), 0);
});

test("bezier hits its end points and midpoint", () => {
  const p0 = { x: 0, y: 0 }, p1 = { x: 50, y: -100 }, p2 = { x: 100, y: 0 };
  assert.deepEqual(quadBezier(0, p0, p1, p2), p0);
  assert.deepEqual(quadBezier(1, p0, p1, p2), p2);
  assert.deepEqual(quadBezier(0.5, p0, p1, p2), { x: 50, y: -50 });
});

test("nearest wall picks the right wall and its run direction", () => {
  const T = { W: 506, H: 900, WALL: 20 };
  assert.equal(nearestWall(21, 400, T).wall, "left");
  assert.equal(nearestWall(485, 400, T).wall, "right");
  assert.equal(nearestWall(250, 22, T).wall, "top");
  assert.equal(nearestWall(250, 879, T).wall, "bottom");
  const l = nearestWall(21, 400, T);
  assert.deepEqual([l.ax, l.ay], [0, 1]);
  const t = nearestWall(250, 22, T);
  assert.deepEqual([t.ax, t.ay], [1, 0]);
});
