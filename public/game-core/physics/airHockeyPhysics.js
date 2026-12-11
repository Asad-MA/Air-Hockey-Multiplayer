/**
 * Air Hockey physics – SHARED by server and client, built on Arcade Physics.
 *
 * !! Keep this file byte-identical in both repos:
 *      Air-Hockey-Colyseus-Server/src/game/airHockeyPhysics.js
 *      Air-Hockey-Multiplayer/public/game-core/physics/airHockeyPhysics.js
 *    Bump PHYSICS_VERSION whenever behaviour changes.
 *
 * There is NO hand-written collision code in here. All contact detection, separation, bounce and
 * momentum transfer is done by Arcade Physics, the same algorithms on both sides:
 *   - server: https://github.com/yandeu/arcade-physics   (Arcade Physics extracted from Phaser, runs in Node)
 *   - client: Phaser 3 Arcade Physics                     (https://docs.phaser.io/phaser/concepts/physics/arcade)
 * This module only describes the table (bodies + colliders) and drives the world with a fixed time step.
 * The platform specific part (how a body is created / stepped) lives in an "engine" adapter passed to the
 * constructor: src/game/arcadeEngine.js on the server, public/game-core/physics/arcadeEngine.js on the client.
 *
 * Bodies (all circles / boxes, Arcade's own shapes):
 *   puck      dynamic circle, bounce < 1, damping (air drag), max speed
 *   paddles   IMMOVABLE circles that are driven by velocity. An immovable body that moves still transfers its
 *             velocity to whatever it hits, which is exactly how a mallet hits a puck: a still puck leaves a
 *             paddle moving at v with ~2v, a puck coming at a still paddle bounces back.
 *   walls     static boxes: two side walls + four end-wall segments leaving the goal mouths open
 *
 * Coordinate system ("host perspective", table units): x right, y down, table is TABLE.W x TABLE.H.
 * Host paddle lives in the bottom half, guest paddle in the top half; goal mouths are centred on the end walls.
 *
 * Containment guard (PHYSICS_VERSION 5): Arcade resolves each collider on its own, so a paddle (immovable) that drives the
 * puck into a wall can leave the puck's centre INSIDE the wall; the next step then separates it the wrong way and the puck
 * escapes the table. After every Arcade step `_contain()` therefore (1) ejects the puck from any wall it overlaps towards the
 * table, (2) backs a paddle off a puck that is pinned against a wall (a mallet cannot crush the puck into the cushion),
 * (3) hard-clamps the puck centre to the playfield (goal mouths excepted). It never fights Arcade in normal play: it only
 * acts when a body is already overlapping a wall.
 *
 * One game tick (1/tickRate s) = round(dt * physicsHz) fixed Arcade steps (at least 1). Arcade has no continuous collision detection, so small
 * fixed sub-steps are what keep a fast puck from tunnelling through a paddle or wall.
 */

export const PHYSICS_VERSION = 5;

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
  puckMaxSpeed: 900,        // units / s
  paddleMaxSpeed: 8000,     // teleport guard for client-supplied input (units / s). Must stay ABOVE a hard mouse flick (~4-6k),
                            // otherwise the authoritative paddle visibly trails the pointer. 8000 = 133 units per 60Hz tick.
  puckDrag: 0.15,           // air drag (1/s): speed decays like exp(-drag * t)
  puckBounce: 0.93,         // Arcade bounce: how much speed survives a bounce (walls and paddles)
  puckMass: 1,
  paddleMass: 1,            // equal masses = Arcade reflects the puck off the paddle in the paddle's own frame
  physicsHz: 240,           // Arcade steps per second inside every tick (so a tick of 1/60 s runs 4 steps)
  restSpeed: 3,             // below this the puck is considered stopped (units / s)
  minHitSpeed: 40,          // below this impact speed no hit event is emitted
});

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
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

// Static wall boxes as [x, y, width, height]: two side walls and the end walls left/right of each goal mouth.
const WALLS = [
  [0, 0, TABLE.WALL, TABLE.H],
  [TABLE.W - TABLE.WALL, 0, TABLE.WALL, TABLE.H],
  [TABLE.WALL, 0, MOUTH_L - TABLE.WALL, TABLE.WALL],
  [MOUTH_R, 0, TABLE.W - TABLE.WALL - MOUTH_R, TABLE.WALL],
  [TABLE.WALL, TABLE.H - TABLE.WALL, MOUTH_L - TABLE.WALL, TABLE.WALL],
  [MOUTH_R, TABLE.H - TABLE.WALL, TABLE.W - TABLE.WALL - MOUTH_R, TABLE.WALL],
];

// Direction pointing from each wall towards the inside of the table (same order as WALLS).
const INWARD = [[1, 0], [-1, 0], [0, 1], [0, 1], [0, -1], [0, -1]];

/**
 * @param {object} opts    overrides for DEFAULTS (the server sends its values to the client in `game_start`)
 * @param {object} engine  Arcade adapter: { circle(x,y,r), box(x,y,w,h), collide(a,b,cb), place(body,x,y), step(dtSeconds), destroy() }
 */
export class AirHockeyPhysics {
  constructor(opts = {}, engine) {
    if (!engine) throw new Error('AirHockeyPhysics needs an Arcade engine adapter');
    this.cfg = { ...DEFAULTS, ...opts };
    this.engine = engine;
    this.events = [];
    this.goal = null; // set to 'host' | 'guest' (the scorer) when a goal happens
    this._pv = { x: 0, y: 0 };   // puck velocity before the current Arcade step (for impact speeds)

    const { cfg } = this;
    this.puckBody = engine.circle(TABLE.W / 2, TABLE.H / 2, TABLE.PUCK_R);
    this.puckBody.setBounce(cfg.puckBounce);
    this.puckBody.setMass(cfg.puckMass);
    this.puckBody.setDamping(true);
    this.puckBody.setDrag(Math.exp(-cfg.puckDrag));   // Arcade damping: velocity *= drag ^ dt
    this.puckBody.setMaxSpeed(cfg.puckMaxSpeed);

    this.paddles = { host: this._newPaddle('host'), guest: this._newPaddle('guest') };
    this.walls = WALLS.map(([x, y, w, h]) => {
      const body = engine.box(x, y, w, h);
      engine.collide(this.puckBody, body, () => this._onWallHit(x, y, w, h));
      return body;
    });
    for (const side of ['host', 'guest']) {
      engine.collide(this.puckBody, this.paddles[side].body, () => this._onPaddleHit(this.paddles[side]));
    }
  }

  /** Read-only view of the puck, in the same shape the rest of the game already uses. */
  get puck() {
    const b = this.puckBody;
    return { x: b.center.x, y: b.center.y, vx: b.velocity.x, vy: b.velocity.y };
  }

  _newPaddle(side) {
    const s = paddleStart(side);
    const body = this.engine.circle(s.x, s.y, TABLE.PADDLE_R);
    body.setImmovable(true);            // kinematic: nothing pushes it, but its velocity still hits the puck
    body.pushable = false;              // Arcade: never displace it on contact (the two Arcade builds differ if this is left on)
    body.setMass(this.cfg.paddleMass);
    this.engine.place(body, s.x, s.y);
    return { side, body, tx: s.x, ty: s.y };
  }

  _paddleView(p) {
    return { x: p.body.center.x, y: p.body.center.y, vx: p.body.velocity.x, vy: p.body.velocity.y };
  }

  /** Reset puck + paddles to the start-of-round layout. */
  reset({ puckX = TABLE.W / 2, puckY = TABLE.H / 2 } = {}) {
    this.engine.place(this.puckBody, puckX, puckY);
    this.puckBody.setVelocity(0, 0);
    for (const side of ['host', 'guest']) {
      const p = this.paddles[side];
      const s = paddleStart(side);
      this.engine.place(p.body, s.x, s.y);
      p.body.setVelocity(0, 0);
      p.tx = s.x; p.ty = s.y;
    }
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

  /** Give each paddle the velocity that takes it to its target this tick (capped by paddleMaxSpeed). */
  _drivePaddles(dt) {
    const maxStep = this.cfg.paddleMaxSpeed * dt;
    for (const side of ['host', 'guest']) {
      const p = this.paddles[side];
      let dx = p.tx - p.body.center.x;
      let dy = p.ty - p.body.center.y;
      const l = len(dx, dy);
      if (l > maxStep) { dx *= maxStep / l; dy *= maxStep / l; }
      p.body.setVelocity(dx / dt, dy / dt);
    }
  }

  /** Paddles only (countdown / goal pause): the puck stays where it is. */
  stepPaddles(dt) {
    this._drivePaddles(dt);
    for (const side of ['host', 'guest']) {
      const p = this.paddles[side];
      this.engine.place(p.body, p.body.center.x + p.body.velocity.x * dt, p.body.center.y + p.body.velocity.y * dt);
    }
  }

  /** Authoritative state in/out – used for client reconciliation and tests. */
  getState() {
    return { puck: this.puck, host: this._paddleView(this.paddles.host), guest: this._paddleView(this.paddles.guest) };
  }

  loadState({ puck, host, guest }) {
    this.engine.place(this.puckBody, puck.x, puck.y);
    this.puckBody.setVelocity(puck.vx, puck.vy);
    for (const [side, st] of [['host', host], ['guest', guest]]) {
      const p = this.paddles[side];
      this.engine.place(p.body, st.x, st.y);
      p.body.setVelocity(st.vx || 0, st.vy || 0);
      p.tx = st.x; p.ty = st.y;
    }
    this.goal = null;
    this.events.length = 0;
  }

  /** Advance the simulation by dt seconds. Returns the goal scorer or null. */
  step(dt) {
    if (this.goal) return this.goal;
    const { cfg, puckBody } = this;

    this._drivePaddles(dt);

    const n = Math.max(1, Math.round(dt * cfg.physicsHz));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this._pv.x = puckBody.velocity.x;
      this._pv.y = puckBody.velocity.y;
      this.engine.step(h);                 // Arcade: move bodies, find overlaps, separate, bounce
      this._contain();                     // safety net: the puck can never end a step outside the table

      // goal: the puck's centre crossed an end line inside the mouth
      const { x, y } = puckBody.center;
      if (x > MOUTH_L && x < MOUTH_R) {
        if (y < TABLE.WALL) { this.goal = 'host'; break; }
        if (y > TABLE.H - TABLE.WALL) { this.goal = 'guest'; break; }
      }
    }
    if (this.goal) return this.goal;

    // The puck is considered stopped below restSpeed (Arcade damping alone never reaches exactly zero).
    if (len(puckBody.velocity.x, puckBody.velocity.y) < cfg.restSpeed) puckBody.setVelocity(0, 0);
    return null;
  }


  /** Circle (the puck) vs every wall box: push it back towards the table and cancel the velocity into the wall. */
  _ejectFromWalls(st) {
    const R = TABLE.PUCK_R;
    const bounce = this.cfg.puckBounce;
    for (let i = 0; i < WALLS.length; i++) {
      const [bx, by, bw, bh] = WALLS[i];
      const [ix, iy] = INWARD[i];
      const qx = clamp(st.x, bx, bx + bw);
      const qy = clamp(st.y, by, by + bh);
      const dx = st.x - qx; const dy = st.y - qy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= (R - 0.01) * (R - 0.01)) continue;
      let nx; let ny; let pen;
      const d = Math.sqrt(d2);
      if (d > 1e-6 && dx * ix + dy * iy >= 0) {
        nx = dx / d; ny = dy / d; pen = R - d;                // touching the wall from the table side
      } else {
        // centre is inside the wall (or already behind it): leave through the table-facing face
        nx = ix; ny = iy;
        const face = ix === 1 ? bx + bw : ix === -1 ? bx : iy === 1 ? by + bh : by;
        const dist = ix !== 0 ? (st.x - face) * ix : (st.y - face) * iy;   // negative = behind the face
        pen = R - dist;
      }
      st.x += nx * pen; st.y += ny * pen;
      const vn = st.vx * nx + st.vy * ny;
      if (vn < 0) { st.vx -= (1 + bounce) * vn * nx; st.vy -= (1 + bounce) * vn * ny; }
      st.moved = true;
    }
  }

  /** Called after every Arcade step. See the "Containment guard" note at the top of this file. */
  _contain() {
    const b = this.puckBody;
    const R = TABLE.PUCK_R;
    const st = { x: b.center.x, y: b.center.y, vx: b.velocity.x, vy: b.velocity.y, moved: false };

    if (!Number.isFinite(st.x + st.y + st.vx + st.vy)) {   // never let a NaN poison the match
      this.engine.place(b, TABLE.W / 2, TABLE.H / 2);
      b.setVelocity(0, 0);
      return;
    }

    this._ejectFromWalls(st);

    // A paddle that is still overlapping the puck here was pushing it into a wall: the paddle gives way.
    const minD = R + TABLE.PADDLE_R;
    for (const side of ['host', 'guest']) {
      const pad = this.paddles[side].body;
      const dx = pad.center.x - st.x; const dy = pad.center.y - st.y;
      const d = len(dx, dy);
      if (d >= minD - 0.01) continue;
      const nx = d > 1e-6 ? dx / d : 0;
      const ny = d > 1e-6 ? dy / d : (side === 'host' ? 1 : -1);
      const pb = paddleBounds(side);
      const px = clamp(st.x + nx * minD, pb.minX, pb.maxX);
      const py = clamp(st.y + ny * minD, pb.minY, pb.maxY);
      this.engine.place(pad, px, py);
      const rest = minD - len(px - st.x, py - st.y);        // paddle was clamped by its own limits (corner): move the puck instead
      if (rest > 0.01) { st.x -= nx * rest; st.y -= ny * rest; st.moved = true; this._ejectFromWalls(st); }
    }

    // Last line of defence: the centre stays on the playfield. Goal mouths are open at the end lines.
    const minX = TABLE.WALL + R; const maxX = TABLE.W - TABLE.WALL - R;
    if (st.x < minX) { st.x = minX; if (st.vx < 0) st.vx = -st.vx * this.cfg.puckBounce; st.moved = true; }
    if (st.x > maxX) { st.x = maxX; if (st.vx > 0) st.vx = -st.vx * this.cfg.puckBounce; st.moved = true; }
    if (!(st.x > MOUTH_L && st.x < MOUTH_R)) {
      const minY = TABLE.WALL + R; const maxY = TABLE.H - TABLE.WALL - R;
      if (st.y < minY) { st.y = minY; if (st.vy < 0) st.vy = -st.vy * this.cfg.puckBounce; st.moved = true; }
      if (st.y > maxY) { st.y = maxY; if (st.vy > 0) st.vy = -st.vy * this.cfg.puckBounce; st.moved = true; }
    }

    // Arcade only enforces maxSpeed at the start of the NEXT step, so a collision can leave a huge velocity in the
    // snapshot (and in the effects driven by it). Clamp it here so the state we publish is always legal.
    const sp = len(st.vx, st.vy);
    if (sp > this.cfg.puckMaxSpeed) {
      const k = this.cfg.puckMaxSpeed / sp;
      st.vx *= k; st.vy *= k; st.moved = true;
    }

    if (st.moved) {
      this.engine.place(b, st.x, st.y);
      b.setVelocity(st.vx, st.vy);
    }
  }

  // ----- impact events (sound / sparks). Pure bookkeeping: Arcade already resolved the contact. -----

  _onPaddleHit(p) {
    const c = this.puckBody.center;
    const pc = p.body.center;
    const dx = c.x - pc.x; const dy = c.y - pc.y;
    const d = len(dx, dy) || 1;
    const nx = dx / d; const ny = dy / d;
    const vn = (this._pv.x - p.body.velocity.x) * nx + (this._pv.y - p.body.velocity.y) * ny;
    if (vn < 0) this._emit('p', pc.x + nx * TABLE.PADDLE_R, pc.y + ny * TABLE.PADDLE_R, -vn);
  }

  _onWallHit(bx, by, bw, bh) {
    const c = this.puckBody.center;
    const qx = clamp(c.x, bx, bx + bw);
    const qy = clamp(c.y, by, by + bh);
    const dx = c.x - qx; const dy = c.y - qy;
    const d = len(dx, dy);
    if (d < 1e-6) return;
    const vn = (this._pv.x * dx + this._pv.y * dy) / d;
    if (vn < 0) this._emit('w', qx, qy, -vn);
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

  /** Free the Arcade world (client: removes the helper zones from the scene). */
  destroy() {
    this.engine.destroy();
  }
}
