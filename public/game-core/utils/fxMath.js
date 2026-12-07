/**
 * Pure helpers for the visual effects (no Phaser, no DOM) so they can be unit-tested with `node --test`.
 */

/** Mulberry32: tiny seedable PRNG (tests need deterministic "random"). */
export function seededRandom(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A jagged lightning path from (ax,ay) to (bx,by).
 * The first and last points are exactly the end points; the offset is largest in the middle and
 * tapers to 0 at both ends so the bolt always "plugs in" where it should.
 * @returns {{x:number,y:number}[]}  segments + 1 points
 */
export function lightningPath(ax, ay, bx, by, { segments = 8, jitter = 10, rng = Math.random } = {}) {
  const n = Math.max(1, Math.floor(segments));
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  const nx = -dy / len; // unit normal
  const ny = dx / len;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const taper = Math.sin(Math.PI * t);             // 0 at the ends, 1 in the middle
    const off = (rng() * 2 - 1) * jitter * taper;
    pts.push({ x: ax + dx * t + nx * off, y: ay + dy * t + ny * off });
  }
  return pts;
}

/** How many coins fly for a given stake: readable at 50, not a flood at 5000. */
export function coinBurstCount(amount, { min = 5, max = 14 } = {}) {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.max(min, Math.min(max, Math.round(amount / 20)));
}

/** "1,200" / "+400" / "-200" / "0" */
export function formatCoins(n, { signed = false } = {}) {
  const v = Math.round(Number.isFinite(n) ? n : 0);
  const body = Math.abs(v).toLocaleString('en-US');
  if (!signed || v === 0) return v < 0 ? `-${body}` : body;
  return `${v > 0 ? '+' : '-'}${body}`;
}

/**
 * What the player gains/loses, exactly as the server settles it:
 * the winner receives `reward`, the loser pays `entryFee`, a draw / cancelled match moves nothing.
 */
export function payoutFor(result, { entryFee = 0, reward = 0 } = {}) {
  if (result === 'win') return reward;
  if (result === 'lose') return -entryFee;
  return 0;
}

/** Quadratic Bezier point, used for the curved coin flight paths. */
export function quadBezier(t, p0, p1, p2) {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
}

/** Which table wall is nearest to a point, and the direction (unit vector) running along it. */
export function nearestWall(x, y, { W, H, WALL }) {
  const d = [
    { wall: 'left', dist: Math.abs(x - WALL), ax: 0, ay: 1, px: WALL, py: y },
    { wall: 'right', dist: Math.abs(x - (W - WALL)), ax: 0, ay: 1, px: W - WALL, py: y },
    { wall: 'top', dist: Math.abs(y - WALL), ax: 1, ay: 0, px: x, py: WALL },
    { wall: 'bottom', dist: Math.abs(y - (H - WALL)), ax: 1, ay: 0, px: x, py: H - WALL },
  ];
  return d.reduce((a, b) => (b.dist < a.dist ? b : a));
}
