import { lightningPath } from '../utils/fxMath.js';
import { drawBolt, reducedMotion } from '../utils/fx.js';
import { getEffect } from '../utils/settings.js';
import { maxArcsFor } from '../utils/fxQuality.js';

const rand = (a, b) => a + Math.random() * (b - a);
const FLICKER_MS = 60;

/**
 * One shared graphics layer for live electricity:
 *  - track(sprite): small arcs crawling around the rim of a paddle / puck (follows the "Glow & arcs" setting)
 *  - burst(x, y):   radial lightning out of a collision point (follows "Collision particles")
 * Arcs re-roll every ~60ms, which is what makes them read as electricity. Counts are capped per level.
 */
export default class ElectricAura {
  constructor(scene, { depth = 2 } = {}) {
    this.scene = scene;
    this.g = scene.add.graphics().setDepth(depth).setBlendMode(Phaser.BlendModes.ADD);
    this.items = [];
    this.bursts = [];
    const glow = getEffect('glow'); const hit = getEffect('collision');
    this.glowOn = glow.on; this.glowScale = glow.scale; this.maxArcs = maxArcsFor(glow.level);
    this.hitOn = hit.on; this.hitScale = hit.scale; this.maxBursts = 12 + maxArcsFor(hit.level) * 3;
    this.reduced = reducedMotion();
  }

  /** @param {Phaser.GameObjects.Image} sprite  @param {{color:number, arcs?:number, level?:()=>number}} o */
  track(sprite, { color, arcs = 2, level = () => 0.4 }) {
    if (!this.glowOn) return null;
    const item = { sprite, color, arcs, level, paths: [], next: 0 };
    this.items.push(item);
    return item;
  }

  /** Radial lightning from a point (screen px). */
  burst(x, y, { color, count = 4, length = 50, life = 170, width = 1.3 } = {}) {
    if (!this.hitOn) return;
    const n = Math.max(1, Math.round(count * this.hitScale));
    for (let i = 0; i < n; i++) {
      if (this.bursts.length >= this.maxBursts) this.bursts.shift();
      const a = Math.random() * Math.PI * 2;
      const len = length * rand(0.55, 1);
      this.bursts.push({ x, y, a, len, color, width, life, max: life, next: 0, pts: null, segs: 5 + Math.floor(len / 16) });
    }
  }

  roll(item) {
    const r = item.sprite.displayWidth / 2;
    const L = Math.min(1, Math.max(0, item.level()));
    const count = Math.min(this.maxArcs, Math.max(1, Math.round(item.arcs * (0.5 + L * 1.1) * this.glowScale)));
    const paths = [];
    for (let i = 0; i < count; i++) {
      const a0 = Math.random() * Math.PI * 2;
      const span = rand(0.45, 1.1);
      const n = 6;
      const pts = [];
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const a = a0 + span * t;
        const rr = r * (0.99 + Math.sin(Math.PI * t) * rand(0.02, 0.16));
        pts.push({ x: Math.cos(a) * rr, y: Math.sin(a) * rr });
      }
      paths.push({ pts, w: 1 });
      if (Math.random() < 0.1 + L * 0.3) {                    // an occasional branch jumps off into the air
        const a = a0 + span * rand(0.2, 0.8);
        const len = r * rand(0.3, 0.5 + L * 0.5);
        paths.push({ pts: lightningPath(Math.cos(a) * r, Math.sin(a) * r, Math.cos(a) * (r + len), Math.sin(a) * (r + len), { segments: 4, jitter: r * 0.18 }), w: 0.9 });
      }
    }
    item.paths = paths;
  }

  update(deltaMs) {
    const g = this.g;
    g.clear();

    for (const it of this.items) {
      const s = it.sprite;
      if (!s.visible || s.alpha < 0.05) continue;
      it.next -= deltaMs;
      if (it.next <= 0 || !it.paths.length) { it.next = FLICKER_MS * rand(0.8, 1.5); this.roll(it); }
      const flicker = (0.65 + Math.random() * 0.3) * s.alpha;
      for (const p of it.paths) {
        const pts = p.pts.map((q) => ({ x: s.x + q.x, y: s.y + q.y }));
        drawBolt(g, pts, { color: it.color, width: p.w, alpha: flicker, lite: true });
      }
    }

    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.life -= deltaMs;
      if (b.life <= 0) { this.bursts.splice(i, 1); continue; }
      b.next -= deltaMs;
      if (!b.pts || b.next <= 0) {
        b.next = FLICKER_MS;
        b.pts = lightningPath(b.x, b.y, b.x + Math.cos(b.a) * b.len, b.y + Math.sin(b.a) * b.len, { segments: b.segs, jitter: b.len * 0.16 });
      }
      const t = b.life / b.max;
      drawBolt(g, b.pts, { color: b.color, width: b.width, alpha: Math.min(1, t * 1.8) * (0.75 + Math.random() * 0.25) });
    }
  }

  destroy() {
    this.g.destroy();
    this.items.length = 0;
    this.bursts.length = 0;
  }
}
