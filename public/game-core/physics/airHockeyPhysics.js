/**
 * Air Hockey physics – SHARED by server and client.
 *
 * !! Keep this file byte-identical in both repos:
 *      Air-Hockey-Colyseus-Server/src/game/airHockeyPhysics.js
 *      Air-Hockey-Multiplayer/public/game-core/physics/airHockeyPhysics.js
 *    The client predicts with exactly the code the server uses, then
 *    reconciles to the server state by replaying its pending inputs.
 *    Bump PHYSICS_VERSION whenever behaviour changes.
 *
 * Pure JS (no Colyseus / DB / Phaser imports) so it can be unit-tested in isolation.
 *
 * Coordinate system ("host perspective", virtual units):
 *   x -> right, y -> down, table is TABLE.W x TABLE.H.
 *   Host paddle lives in the bottom half, guest paddle in the top half.
 *   Goal mouths are centred on the top and bottom end walls.
 *
 * The simulation uses a fixed time step with sub-stepping so fast pucks and
 * fast paddles can never tunnel through each other or through walls.
 */

export const PHYSICS_VERSION = 2;

export const TABLE = Object.freeze({
  W: 506,
  H: 900,
  WALL: 20,        // thickness of side / end walls
  GOAL_W: 170,     // width of each goal mouth
  PUCK_R: 18,
  PADDLE_R: 36,
});

export const MOUTH_L = (TABLE.W - TABLE.GOAL_W) / 2;
export const MOUTH_R = (TABLE.W + TABLE.GOAL_W) / 2;

export const DEFAULTS = Object.freeze({
  puckMaxSpeed: 2800,        // units / s
  paddleMaxSpeed: 5500,     // teleport guard for client-supplied input (units / s)
  puckDrag: 0.15,           // exponential drag coefficient (1/s)
  wallRestitution: 0.92,
  paddleRestitution: 0.99,
  paddleFollowTau: 0,       // s – 0 = paddle moves directly to its input target each tick
  minHitSpeed: 40,          // below this relative speed no hit event is emitted
});

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
// Math.hypot is not bit-identical across JS engines; plain sqrt is.
const len = (x, y) => Math.sqrt(x * x + y * y);

/** Where a paddle may legally be (centre point) for each side. */
export function paddleBounds(side) {
  const { W, H, WALL, PADDLE_R } = TABLE;
  const minX = WALL + PADDLE_R;
  const maxX = W - WALL - PADDLE_R;
  if (side === 'host') {
    return { minX, maxX, minY: H / 2 + PADDLE_R, maxY: H - WALL - PADDLE_R };
  }
  return { minX, maxX, minY: WALL + PADDLE_R, maxY: H / 2 - PADDLE_R };
}

export function paddleStart(side) {
  const b = paddleBounds(side);
  return { x: TABLE.W / 2, y: side === 'host' ? b.maxY - 14 : b.minY + 14 };
}

// End-wall segments (left/right of each goal mouth)
const SEGMENTS = [
  [TABLE.WALL, TABLE.WALL, MOUTH_L, TABLE.WALL],
  [MOUTH_R, TABLE.WALL, TABLE.W - TABLE.WALL, TABLE.WALL],
  [TABLE.WALL, TABLE.H - TABLE.WALL, MOUTH_L, TABLE.H - TABLE.WALL],
  [MOUTH_R, TABLE.H - TABLE.WALL, TABLE.W - TABLE.WALL, TABLE.H - TABLE.WALL],
];

export class AirHockeyPhysics {
  constructor(opts = {}) {
    this.cfg = { ...DEFAULTS, ...opts };
    this.events = [];
    this.puck = { x: TABLE.W / 2, y: TABLE.H / 2, vx: 0, vy: 0 };
    this.paddles = {
      host: this._newPaddle('host'),
      guest: this._newPaddle('guest'),
    };
    this.goal = null; // set to 'host' | 'guest' (the scorer) when a goal happens
  }

  _newPaddle(side) {
    const s = paddleStart(side);
    return { x: s.x, y: s.y, vx: 0, vy: 0, tx: s.x, ty: s.y };
  }

  /** Reset puck + paddles to the start-of-round layout. */
  reset({ puckX = TABLE.W / 2, puckY = TABLE.H / 2 } = {}) {
    this.puck.x = puckX;
    this.puck.y = puckY;
    this.puck.vx = 0;
    this.puck.vy = 0;
    this.paddles.host = this._newPaddle('host');
    this.paddles.guest = this._newPaddle('guest');
    this.goal = null;
    this.events.length = 0;
  }

  /** Set where a paddle wants to be (already in host-perspective coordinates). */
  setPaddleTarget(side, x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const b = paddleBounds(side);
    const p = this.paddles[side];
    p.tx = clamp(x, b.minX, b.maxX);
    p.ty = clamp(y, b.minY, b.maxY);
  }

  /** Compute this tick's paddle motion (position + velocity). Returns previous positions. */
  _planPaddles(dt) {
    const { cfg } = this;
    const alpha = cfg.paddleFollowTau > 0 ? 1 - Math.exp(-dt / cfg.paddleFollowTau) : 1;
    const maxStep = cfg.paddleMaxSpeed * dt;
    const prev = {};
    for (const side of ['host', 'guest']) {
      const p = this.paddles[side];
      prev[side] = { x: p.x, y: p.y };
      let dx = (p.tx - p.x) * alpha;
      let dy = (p.ty - p.y) * alpha;
      const l = len(dx, dy);
      if (l > maxStep) { dx *= maxStep / l; dy *= maxStep / l; }
      p.nx = p.x + dx;
      p.ny = p.y + dy;
      const ivx = (p.nx - p.x) / dt;
      const ivy = (p.ny - p.y) / dt;
      // light low-pass so uneven input arrival does not create velocity spikes
      p.vx = p.vx * 0.4 + ivx * 0.6;
      p.vy = p.vy * 0.4 + ivy * 0.6;
    }
    return prev;
  }

  _commitPaddles() {
    for (const side of ['host', 'guest']) {
      const p = this.paddles[side];
      p.x = p.nx; p.y = p.ny;
    }
  }

  /** Paddles only (countdown / goal pause): puck stays where it is. */
  stepPaddles(dt) {
    this._planPaddles(dt);
    this._commitPaddles();
  }

  /** Authoritative state in/out – used for client reconciliation and tests. */
  getState() {
    const c = (p) => ({ x: p.x, y: p.y, vx: p.vx, vy: p.vy });
    return { puck: c(this.puck), host: c(this.paddles.host), guest: c(this.paddles.guest) };
  }

  loadState({ puck, host, guest }) {
    this.puck.x = puck.x; this.puck.y = puck.y; this.puck.vx = puck.vx; this.puck.vy = puck.vy;
    for (const [side, st] of [['host', host], ['guest', guest]]) {
      const p = this.paddles[side];
      p.x = p.tx = st.x; p.y = p.ty = st.y;
      p.vx = st.vx || 0; p.vy = st.vy || 0;
    }
    this.goal = null;
    this.events.length = 0;
  }

  /** Advance the simulation by dt seconds. Returns the goal scorer or null. */
  step(dt) {
    if (this.goal) return this.goal;
    const { cfg, puck } = this;

    // 1) Move paddles toward their targets.
    const prev = this._planPaddles(dt);

    // 2) Choose sub-steps so relative motion per sub-step < ~0.8 * puck radius.
    const relMax = len(puck.vx, puck.vy) +
      Math.max(len(this.paddles.host.vx, this.paddles.host.vy),
               len(this.paddles.guest.vx, this.paddles.guest.vy));
    const n = clamp(Math.ceil((relMax * dt) / (TABLE.PUCK_R * 0.8)), 1, 8);
    const h = dt / n;

    for (let i = 1; i <= n; i++) {
      for (const side of ['host', 'guest']) {
        const p = this.paddles[side];
        const f = i / n;
        p.cx = prev[side].x + (p.nx - prev[side].x) * f;
        p.cy = prev[side].y + (p.ny - prev[side].y) * f;
      }

      // integrate puck
      puck.x += puck.vx * h;
      puck.y += puck.vy * h;

      // goal check (centre crossed the end line inside the mouth)
      if (puck.x > MOUTH_L && puck.x < MOUTH_R) {
        if (puck.y < TABLE.WALL) { this.goal = 'host'; break; }
        if (puck.y > TABLE.H - TABLE.WALL) { this.goal = 'guest'; break; }
      }

      this._collidePaddle(this.paddles.host);
      this._collidePaddle(this.paddles.guest);
      this._collideWalls();
      // paddle push may have shoved the puck into a wall: resolve once more
      this._collideWalls();
      // puck pinned between paddle and wall: let it squirt out sideways instead of sinking into the paddle
      this._unpin(this.paddles.host);
      this._unpin(this.paddles.guest);
    }

    this._commitPaddles();
    if (this.goal) return this.goal;

    // 3) Drag + speed cap
    const drag = Math.exp(-cfg.puckDrag * dt);
    puck.vx *= drag;
    puck.vy *= drag;
    let sp = len(puck.vx, puck.vy);
    if (sp < 3) { puck.vx = 0; puck.vy = 0; sp = 0; }
    if (sp > cfg.puckMaxSpeed) {
      const k = cfg.puckMaxSpeed / sp;
      puck.vx *= k; puck.vy *= k;
    }
    return null;
  }

  _collideWalls() {
    const { puck, cfg } = this;
    const R = TABLE.PUCK_R;
    const minX = TABLE.WALL + R;
    const maxX = TABLE.W - TABLE.WALL - R;

    if (puck.x < minX) {
      puck.x = minX;
      if (puck.vx < 0) { this._emit('w', puck.x - R, puck.y, -puck.vx); puck.vx = -puck.vx * cfg.wallRestitution; }
    } else if (puck.x > maxX) {
      puck.x = maxX;
      if (puck.vx > 0) { this._emit('w', puck.x + R, puck.y, puck.vx); puck.vx = -puck.vx * cfg.wallRestitution; }
    }

    for (const [ax, ay, bx, by] of SEGMENTS) {
      // closest point on (horizontal) segment to puck centre
      const qx = clamp(puck.x, ax, bx);
      const qy = ay;
      let dx = puck.x - qx;
      let dy = puck.y - qy;
      let dist = len(dx, dy);
      if (dist >= R) continue;
      let nx, ny;
      if (dist < 1e-6) { nx = 0; ny = ay < TABLE.H / 2 ? 1 : -1; dist = 0; }
      else { nx = dx / dist; ny = dy / dist; }
      puck.x = qx + nx * R;
      puck.y = qy + ny * R;
      const vn = puck.vx * nx + puck.vy * ny;
      if (vn < 0) {
        this._emit('w', qx, qy, -vn);
        puck.vx -= (1 + cfg.wallRestitution) * vn * nx;
        puck.vy -= (1 + cfg.wallRestitution) * vn * ny;
      }
    }
  }

  /**
   * If the puck is still overlapping a paddle after wall resolution (squeezed against a wall),
   * slide it along that wall until it just touches the paddle.
   */
  _unpin(p) {
    const { puck } = this;
    const R = TABLE.PUCK_R;
    const minDist = R + TABLE.PADDLE_R;
    const dx = puck.x - p.cx;
    const dy = puck.y - p.cy;
    if (dx * dx + dy * dy >= (minDist - 0.01) * (minDist - 0.01)) return;

    const minX = TABLE.WALL + R, maxX = TABLE.W - TABLE.WALL - R;
    const minY = TABLE.WALL + R, maxY = TABLE.H - TABLE.WALL - R;
    const eps = 0.01;
    const outsideMouth = puck.x < MOUTH_L || puck.x > MOUTH_R;
    const onEnd = outsideMouth && (puck.y <= minY + eps || puck.y >= maxY - eps);
    const onSide = puck.x <= minX + eps || puck.x >= maxX - eps;

    if (onEnd && !onSide) {
      const h2 = minDist * minDist - dy * dy;
      if (h2 <= 0) return;
      const sx = dx >= 0 ? 1 : -1;
      puck.x = clamp(p.cx + sx * Math.sqrt(h2), minX, maxX);
      puck.vx = sx * Math.max(Math.abs(puck.vx), Math.abs(p.vx) * 0.8);
    } else if (onSide && !onEnd) {
      const h2 = minDist * minDist - dx * dx;
      if (h2 <= 0) return;
      const sy = dy >= 0 ? 1 : -1;
      puck.y = clamp(p.cy + sy * Math.sqrt(h2), minY, maxY);
      puck.vy = sy * Math.max(Math.abs(puck.vy), Math.abs(p.vy) * 0.8);
    }
  }

  _collidePaddle(p) {
    const { puck, cfg } = this;
    const minDist = TABLE.PUCK_R + TABLE.PADDLE_R;
    let dx = puck.x - p.cx;
    let dy = puck.y - p.cy;
    let dist = len(dx, dy);
    if (dist >= minDist) return;
    let nx, ny;
    if (dist < 1e-6) { nx = 0; ny = p === this.paddles.host ? -1 : 1; }
    else { nx = dx / dist; ny = dy / dist; }

    puck.x = p.cx + nx * minDist;
    puck.y = p.cy + ny * minDist;

    // velocity relative to the (kinematic) paddle
    const rvx = puck.vx - p.vx;
    const rvy = puck.vy - p.vy;
    const vn = rvx * nx + rvy * ny;
    if (vn >= 0) return; // already separating
    const j = (1 + cfg.paddleRestitution) * vn;
    puck.vx = rvx - j * nx + p.vx;
    puck.vy = rvy - j * ny + p.vy;
    this._emit('p', p.cx + nx * TABLE.PADDLE_R, p.cy + ny * TABLE.PADDLE_R, -vn);
  }

  _emit(kind, x, y, speed) {
    if (speed < this.cfg.minHitSpeed) return;
    if (this.events.length < 16) this.events.push({ k: kind, x, y, s: speed });
  }

  /** Drain and return impact events accumulated since last call. */
  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }
}
