/**
 * Client-side prediction helpers - pure functions, no Phaser, no DOM.
 *
 * !! Keep this file byte-identical in both repos:
 *      Air-Hockey-Colyseus-Server/src/game/predictionCore.js        (used by the network lab: test/netlab)
 *      Air-Hockey-Multiplayer/public/game-core/physics/predictionCore.js   (used by the game scene)
 *
 * The game scene (scenes/game.js) and the headless network lab run exactly these functions, so what the lab measures
 * at 400 ms is what the browser does at 400 ms.
 *
 * Why tuning depends on ping: the client always shows the world "now" (it predicts its own paddle and the puck), while
 * the server's truth about the OPPONENT and about hits the opponent made is one-way-latency old. At 20 ms that gap is
 * invisible. At 200-450 ms the opponent can change the puck's course a quarter of a second before we hear about it, so
 * corrections are large. The tuning below decides how the client lives with that: how far it guesses the opponent
 * paddle ahead, how it blends a correction in (a puck that "teleports" looks broken, one that glides at a plausible
 * speed looks like physics), and when a correction is so large that gliding makes no sense.
 */

/** The values the game shipped with up to Task 11 (what the network lab compares against). */
export const LEGACY_TUNING = Object.freeze({
  oppExtrapMaxS: 0.133,                       // opponent paddle: constant-velocity guess, at most this far ahead
  smoothTau: Object.freeze({ puck: 0.09, opp: 0.06 }),   // s, exponential decay of the visual correction
  correctionSpeed: Object.freeze({ puck: Infinity, opp: Infinity }),   // u/s, max speed at which a correction is unwound
  snapDistance: Object.freeze({ puck: 300, opp: 200 }),  // u, beyond this a correction is a teleport, not a glide
});

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;

/**
 * Tuning for a measured round trip (ms). Below ~60 ms it is the legacy tuning, so a good connection plays exactly as
 * before; above that it blends towards the high-latency tuning, fully reached at `FULL_AT_MS`.
 */
export const FULL_AT_MS = 300;
export const HIGH_PING_TUNING = Object.freeze({
  // Measured with test/netlab (60 s matches, 3-4 seeds, 400 ms RTT) against LEGACY_TUNING:
  //  - guessing the opponent's motion ahead makes things WORSE the further it goes (players change direction constantly):
  //    cap 0.6 s -> 3x the paddle teleports of cap 0; a tiny cap still helps the puck prediction a little
  //  - the old snap distances (puck 300 / opp 200) were the real cause of the visible pops: every correction bigger than
  //    that teleported. At 400 ms corrections of 300-600 units are normal, so they must glide instead.
  oppExtrapMaxS: 0.05,
  smoothTau: Object.freeze({ puck: 0.12, opp: 0.14 }),
  correctionSpeed: Object.freeze({ puck: 1200, opp: 3000 }),   // on top of the puck's own speed (max 900)
  snapDistance: Object.freeze({ puck: 650, opp: 500 }),
});

export function netTuning(rttMs, { legacy = LEGACY_TUNING, high = HIGH_PING_TUNING, fullAt = FULL_AT_MS } = {}) {
  const k = clamp(((Number.isFinite(rttMs) ? rttMs : 0) - 60) / (fullAt - 60), 0, 1);
  // speed limits are blended as 1/speed ("how much it is slowed"), so "unlimited" (1/inf = 0) fades in smoothly instead of
  // staying effectively unlimited until the very end of a linear blend
  const mix = (a, b) => {
    const inv = lerp(a === Infinity ? 0 : 1 / a, b === Infinity ? 0 : 1 / b, k);
    return inv <= 1e-9 ? Infinity : 1 / inv;
  };
  return {
    oppExtrapMaxS: lerp(legacy.oppExtrapMaxS, high.oppExtrapMaxS, k),
    smoothTau: { puck: lerp(legacy.smoothTau.puck, high.smoothTau.puck, k), opp: lerp(legacy.smoothTau.opp, high.smoothTau.opp, k) },
    correctionSpeed: { puck: mix(legacy.correctionSpeed.puck, high.correctionSpeed.puck), opp: mix(legacy.correctionSpeed.opp, high.correctionSpeed.opp) },
    snapDistance: { puck: lerp(legacy.snapDistance.puck, high.snapDistance.puck, k), opp: lerp(legacy.snapDistance.opp, high.snapDistance.opp, k) },
  };
}

/**
 * Round trip estimate from the input backlog: when a snapshot acknowledges input N, the inputs sent after N
 * (= `pendingTicks`) are exactly the ticks that were in flight, i.e. one round trip. Free, continuous, and it includes
 * the server's own scheduling. Smoothed with an exponential average.
 */
export function updateRttEstimate(prevMs, pendingTicks, step, alpha = 0.1) {
  const sample = Math.min(pendingTicks * step * 1000, 2000);   // an outage must not read as a minutes-long ping
  return prevMs == null ? sample : prevMs + (sample - prevMs) * alpha;
}

/**
 * A ping sample is only valid once the server has acknowledged an input sent in the CURRENT epoch. After a goal reset
 * the server drops its queued inputs and starts a new epoch, so for the first round trip the backlog is shorter than
 * the real ping and would read as a falsely good connection.
 */
export const ackedThisEpoch = (ack, epochFirstSeq) => ack >= epochFirstSeq;

/** Opponent paddle target: last server position + constant-velocity guess, capped. */
export function oppTarget(oppSnap, ticksSinceSnap, step, maxTicks) {
  const k = Math.min(ticksSinceSnap, maxTicks) * step;
  return { x: oppSnap.x + oppSnap.vx * k, y: oppSnap.y + oppSnap.vy * k };
}

/** One deterministic tick, identical order to the server: inputs -> physics. */
export function simTick(sim, input, opp, step, playing) {
  sim.setPaddleTarget('host', input.x, input.y);
  sim.setPaddleTarget('guest', opp.x, opp.y);
  if (playing) sim.step(step);
  else sim.stepPaddles(step);   // countdown / goal pause
}

/**
 * Rewind to the authoritative snapshot and replay every input the server has not applied yet.
 * `pending` must already have the acknowledged inputs removed. Returns the new opponent snapshot and how many ticks
 * were replayed (the CPU cost of this reconcile).
 */
export function replayFromSnapshot(sim, snap, pending, { step, oppMaxTicks, playing }) {
  sim.loadState({ puck: snap.puck, host: snap.you, guest: snap.opp });
  const oppSnap = { x: snap.opp.x, y: snap.opp.y, vx: snap.opp.vx, vy: snap.opp.vy };
  for (let i = 0; i < pending.length; i++) {
    simTick(sim, pending[i], oppTarget(oppSnap, i + 1, step, oppMaxTicks), step, playing);
  }
  sim.drainEvents();   // replayed collisions already played (or not) - no duplicate effects
  return { oppSnap, replayed: pending.length };
}

/**
 * Unwind a visual correction offset for one frame: exponential decay with time constant `tau`, but never faster than
 * `maxSpeed` units / s (a puck that crosses 300 units in one frame looks like a teleport; at 1500 u/s it looks like a
 * quick slide). Mutates and returns `off`.
 */
export function decayOffset(off, dt, tau, maxSpeed = Infinity) {
  const mag = Math.hypot(off.x, off.y);
  if (mag < 1e-9) { off.x = off.y = 0; return off; }
  const k = Math.exp(-dt / tau);
  let target = mag * k;
  const floor = mag - maxSpeed * dt;
  if (target < floor) target = Math.max(0, floor);
  const s = target / mag;
  off.x *= s; off.y *= s;
  return off;
}

/** Visual offset that keeps the shown position where it was after the simulation jumped to `target` (or 0 if too far). */
export function correctionOffset(shown, target, snapDistance) {
  const dx = shown.x - target.x;
  const dy = shown.y - target.y;
  const far = dx * dx + dy * dy > snapDistance * snapDistance;
  return far ? { x: 0, y: 0 } : { x: dx, y: dy };
}
