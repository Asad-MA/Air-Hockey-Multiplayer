import { TABLE, MOUTH_L, MOUTH_R } from '../physics/airHockeyPhysics.js';
import { COLORS } from '../utils/fx.js';
import { getEffect } from '../utils/settings.js';
import { maxSparksFor } from '../utils/fxQuality.js';

const rand = (a, b) => a + Math.random() * (b - a);
const DRAG = 1.9;           // 1/s: sparks lose speed like real ones in air
const WALL_E = 0.55;        // restitution on the table walls
const BODY_E = 0.5;         // restitution on the puck / paddles
const MIN_SPEED = 25;       // below this a spark is "spent"

/**
 * Collision sparks with a lifetime and real (little) physics:
 *  - they fly out of a hit with speed scaled by the impact, slow down with drag and fade over 0.4-1.2 s
 *  - they bounce off the table walls (restitution 0.55, losing a little life each bounce) and fly out of the
 *    goal mouths instead of bouncing there
 *  - they bounce off the puck and both paddles (circles reported by `getBodies()`)
 * Positions are screen pixels; the table walls come from the physics constants + the frame scale.
 * Count is capped by the "collision particles" level so ULTRA stays playable.
 */
export default class SparkSystem {
  /**
   * @param {Phaser.Scene} scene  must have scene.gameFrame
   * @param {() => Array<{x:number,y:number,r:number}>} getBodies  circles in screen px (puck, paddles)
   */
  constructor(scene, getBodies) {
    this.scene = scene;
    this.getBodies = getBodies;
    const e = getEffect('collision');
    this.scale = e.scale;
    this.max = maxSparksFor(e.level);
    this.g = scene.add.graphics().setDepth(3).setBlendMode(Phaser.BlendModes.ADD);
    this.pool = [];
    this.live = 0;
    for (let i = 0; i < this.max; i++) this.pool.push({ on: false, x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 1, color: 0xffffff, w: 1, bounces: 0 });
  }

  get bounds() {
    const f = this.scene.gameFrame; const sf = f.scaleFactor;
    return {
      l: f.frameX + TABLE.WALL * sf, r: f.frameX + (TABLE.W - TABLE.WALL) * sf,
      t: f.frameY + TABLE.WALL * sf, b: f.frameY + (TABLE.H - TABLE.WALL) * sf,
      ml: f.frameX + MOUTH_L * sf, mr: f.frameX + MOUTH_R * sf,
    };
  }

  /**
   * Throw sparks out of a collision.
   * @param {number} x @param {number} y   contact point (screen px)
   * @param {{color:number, power:number, dirX?:number, dirY?:number, spread?:number, count?:number}} o
   *   dirX/dirY: preferred direction (e.g. the surface normal); spread = how wide the fan is (radians)
   */
  burst(x, y, { color = COLORS.cyan, power = 0.6, dirX = 0, dirY = 0, spread = Math.PI * 2, count } = {}) {
    if (this.max <= 0) return;
    const sf = this.scene.gameFrame.scaleFactor;
    const n = count != null ? count : Math.max(1, Math.round((4 + power * 11) * this.scale));
    const base = Math.atan2(dirY, dirX);
    const directed = dirX !== 0 || dirY !== 0;
    for (let i = 0; i < n; i++) {
      const s = this.pool.find((p) => !p.on);
      if (!s) return;                                           // pool exhausted: drop the rest
      const a = directed ? base + rand(-spread / 2, spread / 2) : Math.random() * Math.PI * 2;
      const speed = rand(110, 330) * (0.45 + power * 0.9) * sf;
      s.on = true; s.x = x; s.y = y; s.vx = Math.cos(a) * speed; s.vy = Math.sin(a) * speed;
      s.max = s.life = rand(0.4, 0.75) + power * 0.45;
      s.color = Math.random() < 0.35 ? COLORS.white : Math.random() < 0.5 ? color : COLORS.electric;
      s.w = rand(0.8, 1.6) * Math.max(0.8, sf); s.bounces = 0;
      this.live++;
    }
  }

  update(deltaMs) {
    if (this.max <= 0) return;
    const g = this.g;
    g.clear();
    if (!this.live) return;
    const dt = Math.min(0.05, Math.max(0.001, deltaMs / 1000));
    const b = this.bounds;
    const bodies = this.getBodies ? this.getBodies() : [];
    const drag = Math.exp(-DRAG * dt);

    for (const s of this.pool) {
      if (!s.on) continue;
      s.life -= dt;
      s.vx *= drag; s.vy *= drag;
      const speed = Math.hypot(s.vx, s.vy);
      if (s.life <= 0 || speed < MIN_SPEED) { s.on = false; this.live--; continue; }
      s.x += s.vx * dt; s.y += s.vy * dt;

      // table walls: bounce, except through the goal mouths where the spark simply leaves the table
      let dead = false;
      if (s.x < b.l) { s.x = b.l; s.vx = Math.abs(s.vx) * WALL_E; s.life *= 0.85; s.bounces++; }
      else if (s.x > b.r) { s.x = b.r; s.vx = -Math.abs(s.vx) * WALL_E; s.life *= 0.85; s.bounces++; }
      if (s.y < b.t) {
        if (s.x > b.ml && s.x < b.mr) dead = true; else { s.y = b.t; s.vy = Math.abs(s.vy) * WALL_E; s.life *= 0.85; s.bounces++; }
      } else if (s.y > b.b) {
        if (s.x > b.ml && s.x < b.mr) dead = true; else { s.y = b.b; s.vy = -Math.abs(s.vy) * WALL_E; s.life *= 0.85; s.bounces++; }
      }
      if (dead) { s.on = false; this.live--; continue; }

      // puck + paddles: circle collision
      for (const c of bodies) {
        const dx = s.x - c.x; const dy = s.y - c.y; const d2 = dx * dx + dy * dy;
        if (d2 < c.r * c.r && d2 > 0.0001) {
          const d = Math.sqrt(d2); const nx = dx / d; const ny = dy / d;
          s.x = c.x + nx * (c.r + 0.5); s.y = c.y + ny * (c.r + 0.5);
          const vn = s.vx * nx + s.vy * ny;
          if (vn < 0) { s.vx -= (1 + BODY_E) * vn * nx; s.vy -= (1 + BODY_E) * vn * ny; s.life *= 0.9; s.bounces++; }
        }
      }

      // draw: a streak along the velocity, fading with the remaining life, brighter right after a bounce
      const k = Math.max(0, s.life / s.max);
      const tail = 0.022;
      const x2 = s.x - s.vx * tail; const y2 = s.y - s.vy * tail;
      g.lineStyle(s.w * 3, s.color, 0.18 * k);
      g.lineBetween(s.x, s.y, x2, y2);
      g.lineStyle(s.w, s.color === COLORS.white ? 0xffffff : s.color, 0.95 * Math.min(1, k * 1.6));
      g.lineBetween(s.x, s.y, x2, y2);
    }
  }

  destroy() {
    this.g.destroy();
    this.pool.length = 0;
  }
}
