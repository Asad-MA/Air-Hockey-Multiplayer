import { lightningPath } from '../utils/fxMath.js';
import { drawBolt, fxScale, fxLevel, reducedMotion } from '../utils/fx.js';
import { maxArcsFor } from '../utils/fxQuality.js';

const rand = (a, b) => a + Math.random() * (b - a);
const FLICKER_MS = 55;

/**
 * One shared graphics layer that draws all the live electricity:
 *  - track(sprite): small arcs that crawl around the rim of a paddle / puck and jump outwards
 *    (more of them the faster the object moves: `level()` returns 0..1)
 *  - burst(x, y):   radial lightning that fans out of a collision point
 * Everything is additive neon; arcs re-roll every ~55ms, which is what makes it read as electricity.
 */
export default class ElectricAura {
  constructor(scene, { depth = 2 } = {}) {
    this.scene = scene;
    this.g = scene.add.graphics().setDepth(depth).setBlendMode(Phaser.BlendModes.ADD);
    this.items = [];
    this.bursts = [];
    this.scale = fxScale();
    this.maxArcs = maxArcsFor(fxLevel());
    this.reduced = reducedMotion();
  }

  /** @param {Phaser.GameObjects.Image} sprite  @param {{color:number, arcs?:number, level?:()=>number}} o */
  track(sprite, { color, arcs = 3, level = () => 0.4 }) {
    const item = { sprite, color, arcs, level, paths: [], next: 0 };
    this.items.push(item);
    return item;
  }

  /** Radial lightning from a point (screen px). */
  burst(x, y, { color, count = 6, length = 60, life = 190, width = 1.5 } = {}) {
    const n = Math.max(2, Math.round(count * this.scale));
    for (let i = 0; i < n; i++) {
      if (this.bursts.length > 40 + this.maxArcs * 5) this.bursts.shift();      // hard cap
      const a = Math.random() * Math.PI * 2;
      const len = length * rand(0.55, 1);
      this.bursts.push({
        x, y, a, len, color, width, life, max: life, next: 0, pts: null,
        segs: 6 + Math.floor(len / 14),
      });
    }
  }

  roll(item) {
    const r = item.sprite.displayWidth / 2;
    const L = Math.min(1, Math.max(0, item.level()));
    const count = Math.min(this.maxArcs, Math.max(1, Math.round(item.arcs * (0.5 + L * 1.4) * this.scale)));
    const paths = [];
    for (let i = 0; i < count; i++) {
      // an arc that crawls along the rim
      const a0 = Math.random() * Math.PI * 2;
      const span = rand(0.5, 1.3);
      const n = 7;
      const pts = [];
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const a = a0 + span * t;
        const rr = r * (0.99 + Math.sin(Math.PI * t) * rand(0.02, 0.2));
        pts.push({ x: Math.cos(a) * rr, y: Math.sin(a) * rr });
      }
      paths.push({ pts, w: 1.1 });
      // sometimes a branch jumps off into the air
      if (Math.random() < 0.25 + L * 0.5) {
        const a = a0 + span * rand(0.2, 0.8);
        const len = r * rand(0.35, 0.65 + L * 0.7);
        const p = lightningPath(Math.cos(a) * r, Math.sin(a) * r, Math.cos(a) * (r + len), Math.sin(a) * (r + len), { segments: 5, jitter: r * 0.2 });
        paths.push({ pts: p, w: 0.9 });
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
      const flicker = 0.7 + Math.random() * 0.3;
      for (const p of it.paths) {
        const pts = p.pts.map((q) => ({ x: s.x + q.x, y: s.y + q.y }));
        drawBolt(g, pts, { color: it.color, width: p.w, alpha: flicker * s.alpha });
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
        // the root stays welded to the hit point, the tip gets a little shorter as it fades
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
