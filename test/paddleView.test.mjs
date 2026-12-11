import test from "node:test";
import assert from "node:assert/strict";
import { drawnPaddle } from "../public/game-core/utils/paddleView.js";
import { TABLE, paddleBounds } from "../public/game-core/physics/airHockeyPhysics.js";

const bounds = paddleBounds("host");
const opts = { maxSpeed: 8000, step: 1 / 60 };
const far = { x: 253, y: 100 };   // a puck nowhere near

test("follows the pointer exactly when nothing is in the way", () => {
  const p = drawnPaddle({ x: 200, y: 700 }, { x: 190, y: 695 }, far, bounds, opts);
  assert.deepEqual(p, { x: 200, y: 700 });
});

test("never runs further ahead of the simulated paddle than the speed cap allows", () => {
  const sim = { x: 100, y: 700 };
  const p = drawnPaddle({ x: 460, y: 700 }, sim, far, bounds, opts);   // pointer teleported 360 units
  const lead = 8000 * (1 / 60) * 1.5;
  assert.ok(Math.abs(p.x - sim.x - lead) < 1e-6, `x ${p.x}`);
  assert.equal(p.y, 700);
});

test("the drawn paddle never overlaps the puck, however hard the pointer pushes into it", () => {
  const puck = { x: 253, y: 650 };
  for (const target of [{ x: 253, y: 650 }, { x: 253, y: 600 }, { x: 240, y: 640 }, { x: 300, y: 700 }]) {
    const p = drawnPaddle(target, { x: 253, y: 720 }, puck, bounds, opts);
    const d = Math.hypot(p.x - puck.x, p.y - puck.y);
    assert.ok(d >= TABLE.PUCK_R + TABLE.PADDLE_R - 1e-6, `overlap for ${JSON.stringify(target)}: ${d}`);
  }
});

test("a pointer in the puck's far side is pushed out along the line from the puck, not teleported", () => {
  const puck = { x: 253, y: 650 };
  const p = drawnPaddle({ x: 253, y: 620 }, { x: 253, y: 700 }, puck, bounds, opts);   // pointer is above (past) the puck
  assert.ok(Math.hypot(p.x - puck.x, p.y - puck.y) - 54 < 1e-6);
});

test("stays inside the paddle's own bounds when pushed out of a puck in a corner", () => {
  const puck = { x: 40, y: TABLE.H - 40 };
  const p = drawnPaddle({ x: 40, y: TABLE.H - 40 }, { x: 80, y: TABLE.H - 60 }, puck, bounds, opts);
  assert.ok(p.x >= bounds.minX && p.x <= bounds.maxX && p.y >= bounds.minY && p.y <= bounds.maxY, JSON.stringify(p));
});
