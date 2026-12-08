import { TABLE, MOUTH_L, MOUTH_R } from '../physics/airHockeyPhysics.js';
import { lightningPath, nearestWall } from '../utils/fxMath.js';
import { COLORS, drawBolt, ensureFxTextures, reducedMotion } from '../utils/fx.js';
import { getEffect } from '../utils/settings.js';

const TOP_COLOR = COLORS.magenta;     // the opponent's half
const BOTTOM_COLOR = COLORS.cyan;     // my half
const FLICKER_MS = 45;           // a bolt re-rolls its zig-zag this often -> real electric flicker

const lerp = (a, b, t) => a + (b - a) * t;
const colorAt = (vy) => (vy < TABLE.H / 2 ? TOP_COLOR : BOTTOM_COLOR);

/**
 * Electric sparks on the table frame.
 *  - ambient : a small arc crackles somewhere along the frame every second or so
 *  - hit()   : a wall hit throws arcs along the wall from the contact point + a spark shower + a short glow of that wall
 *  - goal()  : a big surge across the goal mouth and down the side walls
 * All coordinates passed in are virtual table units (same as the physics); conversion to screen is internal.
 */
export default class FrameSparks {
  constructor(scene) {
    this.scene = scene;
    ensureFxTextures(scene);
    const wall = getEffect('wallSparks'); const board = getEffect('board');
    this.scale = wall.scale;                 // hits + goal surges follow "Boundary sparks"
    this.hitOn = wall.on;
    this.ambientOn = board.on;               // the random crackle follows "Board particles"
    this.ambientScale = board.scale;
    this.reduced = reducedMotion();

    this.glowLayer = scene.add.graphics().setDepth(2).setBlendMode(Phaser.BlendModes.ADD);
    this.boltLayer = scene.add.graphics().setDepth(3).setBlendMode(Phaser.BlendModes.ADD);
    this.bolts = [];      // { a:{x,y}, b:{x,y}, color, width, jitter, segments, life, max, nextFlicker, pts }
    this.flashes = [];    // { pts:[{x,y}], color, life, max }

    this.sparks = scene.add.particles(0, 0, 'fx-dot', {
      lifespan: { min: 220, max: 520 },
      speed: { min: 50, max: 230 },
      scale: { start: 0.28, end: 0 },
      alpha: { start: 1, end: 0 },
      tint: [COLORS.white, COLORS.cyan, COLORS.magenta],
      blendMode: 'ADD',
      emitting: false,
    }).setDepth(3);

    this.alive = true;
    if (this.ambientOn) this.scheduleAmbient();
  }

  /* ───────────── coordinate helpers ───────────── */

  toScreen(vx, vy) {
    const f = this.scene.gameFrame;
    return { x: f.frameX + vx * f.scaleFactor, y: f.frameY + vy * f.scaleFactor };
  }

  get sf() { return this.scene.gameFrame.scaleFactor; }

  /* ───────────── public effects ───────────── */

  /** A wall was hit at virtual point (x,y) with impact speed `s`. */
  hit(x, y, s = 300) {
    if (!this.alive || !this.hitOn) return;
    const power = Math.min(1, s / 800);
    const wall = nearestWall(x, y, TABLE);
    const color = colorAt(wall.py);
    const len = lerp(70, 200, power);

    // arcs run both ways along the wall, never past its ends (or into the goal mouth)
    const [lo, hi] = this.wallSpan(wall);
    const along = wall.ax ? wall.px : wall.py;
    const reach = (dir) => Math.max(0, Math.min(len, dir > 0 ? hi - along : along - lo));
    for (const dir of [-1, 1]) {
      const r = reach(dir);
      if (r < 8) continue;
      this.addBolt(
        { x: wall.px, y: wall.py },
        { x: wall.px + wall.ax * dir * r, y: wall.py + wall.ay * dir * r },
        { color, width: 2 + power * 1.4, jitter: 9 + power * 6, life: 260 + power * 200, segments: 12 },
      );
    }
    // a short branch jumping off the wall into the table
    if (!this.reduced) {
      const inward = { x: wall.ay ? (wall.px < TABLE.W / 2 ? 1 : -1) : 0, y: wall.ax ? (wall.py < TABLE.H / 2 ? 1 : -1) : 0 };
      this.addBolt(
        { x: wall.px, y: wall.py },
        { x: wall.px + inward.x * (18 + power * 22), y: wall.py + inward.y * (18 + power * 22) },
        { color: COLORS.white, width: 1.2, jitter: 4, life: 150, segments: 4 },
      );
    }

    this.addFlash(wall, color, len);
    const p = this.toScreen(wall.px, wall.py);
    this.sparks.emitParticleAt(p.x, p.y, Math.max(1, Math.round((6 + power * 11) * this.scale)));
  }

  /** `towardTop`: the puck went into the TOP goal (the player scored). */
  goal(towardTop) {
    if (!this.alive || !this.hitOn) return;
    if (!this.alive) return;
    const y = towardTop ? TABLE.WALL : TABLE.H - TABLE.WALL;
    const inward = towardTop ? 1 : -1;
    const color = towardTop ? TOP_COLOR : BOTTOM_COLOR;

    // crackle across the mouth, post to post
    const strands = this.reduced ? 1 : 3;
    for (let i = 0; i < strands; i++) {
      const yy = y + inward * i * 7;
      this.addBolt({ x: MOUTH_L, y: yy }, { x: MOUTH_R, y: yy }, { color: i ? color : COLORS.white, width: 2.4 - i * 0.5, jitter: 14, segments: 14, life: 700 });
    }
    // long arcs down both side walls
    for (const wx of [TABLE.WALL, TABLE.W - TABLE.WALL]) {
      this.addBolt({ x: wx, y }, { x: wx, y: y + inward * 300 }, { color, width: 2, jitter: 9, segments: 16, life: 600 });
    }
    // and along the end wall to each post
    this.addBolt({ x: TABLE.WALL, y }, { x: MOUTH_L, y }, { color, width: 2, jitter: 6, segments: 8, life: 600 });
    this.addBolt({ x: MOUTH_R, y }, { x: TABLE.W - TABLE.WALL, y }, { color, width: 2, jitter: 6, segments: 8, life: 600 });

    for (const x of [MOUTH_L, MOUTH_R, TABLE.W / 2]) {
      const p = this.toScreen(x, y);
      this.sparks.emitParticleAt(p.x, p.y, Math.round(14 * this.scale));
    }
    this.addFlash({ wall: 'goal', ax: 1, ay: 0, px: TABLE.W / 2, py: y }, color, TABLE.W);
  }

  /* ───────────── internals ───────────── */

  /** Straight stretch of a wall (along its axis) where arcs may run. */
  wallSpan(wall) {
    if (wall.wall === 'left' || wall.wall === 'right') return [TABLE.WALL, TABLE.H - TABLE.WALL];
    return [TABLE.WALL, TABLE.W - TABLE.WALL];
  }

  addBolt(a, b, { color = COLORS.cyan, width = 2, jitter = 8, segments = 9, life = 220 } = {}) {
    if (this.bolts.length > 40) this.bolts.shift();     // hard cap: effects must never pile up
    this.bolts.push({ a, b, color, width, jitter, segments, life, max: life, nextFlicker: 0, pts: null });
  }

  addFlash(wall, color, len) {
    const along = wall.ax ? wall.px : wall.py;
    const [lo, hi] = this.wallSpan(wall);
    const from = Math.max(lo, along - len);
    const to = Math.min(hi, along + len);
    const a = wall.ax ? { x: from, y: wall.py } : { x: wall.px, y: from };
    const b = wall.ax ? { x: to, y: wall.py } : { x: wall.px, y: to };
    this.flashes.push({ a, b, color, life: 320, max: 320 });
    if (this.flashes.length > 12) this.flashes.shift();
  }

  scheduleAmbient() {
    if (!this.alive) return;
    const base = this.reduced ? 3000 : 700;
    this.ambientTimer = this.scene.time.delayedCall(base + Math.random() * 1400, () => {
      this.ambient();
      this.scheduleAmbient();
    });
  }

  /** A little arc crackling on a random bit of the frame. */
  ambient() {
    if (!this.alive || this.reduced) return;
    const side = Math.floor(Math.random() * 4);
    const len = 30 + Math.random() * 50;
    let a, b;
    if (side < 2) {                                   // left / right wall
      const x = side ? TABLE.W - TABLE.WALL : TABLE.WALL;
      const y = 60 + Math.random() * (TABLE.H - 120 - len);
      a = { x, y }; b = { x, y: y + len };
    } else {                                          // end walls: stay out of the goal mouths
      const y = side === 2 ? TABLE.WALL : TABLE.H - TABLE.WALL;
      const left = Math.random() < 0.5;
      const x0 = left ? TABLE.WALL + 4 + Math.random() * (MOUTH_L - TABLE.WALL - len - 8) : MOUTH_R + 4 + Math.random() * (TABLE.W - TABLE.WALL - MOUTH_R - len - 8);
      a = { x: x0, y }; b = { x: x0 + len, y };
    }
    this.addBolt(a, b, { color: colorAt(a.y), width: 1.1, jitter: 5, segments: 6, life: 170 });
    const p = this.toScreen(a.x, a.y);
    this.sparks.emitParticleAt(p.x, p.y, Math.max(1, Math.round(2 * this.ambientScale)));
  }

  /** Called every frame with the frame delta (ms). */
  update(deltaMs) {
    if (!this.alive) return;
    const g = this.boltLayer;
    const fl = this.glowLayer;
    g.clear();
    fl.clear();
    if (!this.bolts.length && !this.flashes.length) return;

    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.life -= deltaMs;
      if (f.life <= 0) { this.flashes.splice(i, 1); continue; }
      const t = f.life / f.max;
      const a = this.toScreen(f.a.x, f.a.y);
      const b = this.toScreen(f.b.x, f.b.y);
      fl.lineStyle(14 * this.sf, f.color, 0.3 * t);
      fl.lineBetween(a.x, a.y, b.x, b.y);
      fl.lineStyle(3 * this.sf, 0xffffff, 0.7 * t);
      fl.lineBetween(a.x, a.y, b.x, b.y);
    }

    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      b.life -= deltaMs;
      if (b.life <= 0) { this.bolts.splice(i, 1); continue; }
      b.nextFlicker -= deltaMs;
      if (!b.pts || b.nextFlicker <= 0) {
        b.nextFlicker = FLICKER_MS;
        const A = this.toScreen(b.a.x, b.a.y);
        const B = this.toScreen(b.b.x, b.b.y);
        b.pts = lightningPath(A.x, A.y, B.x, B.y, { segments: b.segments, jitter: b.jitter * this.sf });
      }
      const t = b.life / b.max;
      // quick pop, then fade, with a little random dimming so it reads as electricity, not a neon tube
      const flicker = 0.75 + Math.random() * 0.25;
      drawBolt(g, b.pts, { color: b.color, width: b.width * this.sf, alpha: Math.min(1, t * 1.6) * flicker });
    }
  }

  destroy() {
    this.alive = false;
    if (this.ambientTimer) this.ambientTimer.remove(false);
    this.glowLayer.destroy();
    this.boltLayer.destroy();
    this.sparks.destroy();
    this.bolts.length = 0;
    this.flashes.length = 0;
  }
}
