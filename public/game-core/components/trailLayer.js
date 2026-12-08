import { getEffect } from '../utils/settings.js';
import { trailSegmentsFor } from '../utils/fxQuality.js';

const lerpColor = (a, b, t) => {
  const ar = (a >> 16) & 255; const ag = (a >> 8) & 255; const ab = a & 255;
  const br = (b >> 16) & 255; const bg = (b >> 8) & 255; const bb = b & 255;
  return (Math.round(ar + (br - ar) * t) << 16) | (Math.round(ag + (bg - ag) * t) << 8) | Math.round(ab + (bb - ab) * t);
};

/**
 * Motion trails for the puck and the paddles, drawn as tapered, additive ribbons into ONE graphics layer.
 *  - the trail is made of the real recent positions (time-sampled), so it curves with the motion
 *  - its length follows the speed: a fast puck drags a long comet, a resting paddle has none
 *  - width tapers to a point and the colour cools from the head colour to the tail colour while it fades
 * Segment count / length scale with the "trails" level.
 */
export default class TrailLayer {
  constructor(scene, { depth = 1 } = {}) {
    this.scene = scene;
    const e = getEffect('trails');
    this.segments = trailSegmentsFor(e.level);
    this.lengthK = { normal: 0.85, high: 1, veryhigh: 1.2, ultra: 1.4 }[e.level] || 1;
    this.g = scene.add.graphics().setDepth(depth).setBlendMode(Phaser.BlendModes.ADD);
    this.ribbons = [];
  }

  /**
   * @param {Phaser.GameObjects.Image} target  sprite to follow
   * @param {{head:number, tail:number, life:number, width:number, refSpeed:number, hot?:boolean}} o
   *   life: seconds of history at full speed, width: fraction of the sprite radius, refSpeed: px/s of a "fast" mover
   */
  add(target, o) {
    const r = { target, head: o.head, tail: o.tail, life: o.life, width: o.width, refSpeed: o.refSpeed, hot: !!o.hot, pts: [], speed: 0, last: { x: target.x, y: target.y }, sample: 0 };
    this.ribbons.push(r);
    return r;
  }

  update(deltaMs) {
    const g = this.g;
    g.clear();
    const dt = Math.max(0.001, Math.min(0.1, deltaMs / 1000));
    for (const r of this.ribbons) {
      const s = r.target;
      const vis = s.visible && s.alpha > 0.05;
      const dx = s.x - r.last.x; const dy = s.y - r.last.y;
      const dist = Math.hypot(dx, dy);
      const inst = dist / dt;
      r.last.x = s.x; r.last.y = s.y;
      if (!vis || dist > s.displayWidth * 4) { r.pts.length = 0; r.speed = 0; continue; }       // hidden / teleported (goal reset): start a fresh trail
      r.speed += (inst - r.speed) * Math.min(1, dt * 14);

      // how much history to keep: proportional to speed
      const k = Math.min(1, r.speed / r.refSpeed);
      const life = r.life * this.lengthK * Math.max(0.12, k);
      const interval = Math.max(0.008, (r.life * this.lengthK) / this.segments);
      r.sample -= dt;
      if (r.sample <= 0 && dist > 0.2) { r.pts.push({ x: s.x, y: s.y, age: 0 }); r.sample = interval; }
      for (const p of r.pts) p.age += dt;
      while (r.pts.length && r.pts[0].age > life) r.pts.shift();
      if (r.pts.length > this.segments + 2) r.pts.splice(0, r.pts.length - this.segments - 2);
      if (r.pts.length < 2 || k < 0.04) continue;

      const rad = s.displayWidth / 2;
      const maxW = rad * r.width * (0.5 + 0.5 * k);
      const curve = this.smooth(r.pts, s, life);
      for (let i = 0; i + 1 < curve.length; i++) {
        const a = curve[i]; const b2 = curve[i + 1];
        const f = Math.max(0, 1 - a.age / life);           // 1 at the head, 0 at the tail
        const w = maxW * Math.pow(f, 0.85);
        if (w < 0.3) continue;
        const col = lerpColor(r.tail, r.head, f);
        const al = Math.pow(f, 1.5);
        g.lineStyle(w * 2.3, col, 0.2 * al * k);            // soft glow
        g.lineBetween(a.x, a.y, b2.x, b2.y);
        g.lineStyle(w, col, 0.85 * al);                     // body
        g.lineBetween(a.x, a.y, b2.x, b2.y);
        if (r.hot) { g.lineStyle(Math.max(1, w * 0.35), 0xffffff, 0.8 * al * al); g.lineBetween(a.x, a.y, b2.x, b2.y); }   // white-hot core (the puck)
      }
    }
  }

  /**
   * Catmull-Rom smoothing of the recorded positions, so the trail is a flowing curve instead of a chain of straight
   * pieces (fast, widely spaced samples get more subdivisions; slow ones none).
   */
  smooth(pts, head, life) {
    const n = pts.length;
    const all = pts.map((p) => ({ x: p.x, y: p.y, age: p.age }));
    all.push({ x: head.x, y: head.y, age: 0 });
    const out = [];
    for (let i = 0; i < all.length - 1; i++) {
      const p0 = all[Math.max(0, i - 1)]; const p1 = all[i]; const p2 = all[i + 1]; const p3 = all[Math.min(all.length - 1, i + 2)];
      const d = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const sub = Math.max(1, Math.min(5, Math.ceil(d / 7)));
      for (let k = 0; k < sub; k++) {
        const t = k / sub; const t2 = t * t; const t3 = t2 * t;
        const cr = (a, b, c, e) => 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - e) * t2 + (-a + 3 * b - 3 * c + e) * t3);
        out.push({ x: cr(p0.x, p1.x, p2.x, p3.x), y: cr(p0.y, p1.y, p2.y, p3.y), age: p1.age + (p2.age - p1.age) * t });
      }
    }
    out.push(all[n]);
    return out;
  }

  destroy() {
    this.g.destroy();
    this.ribbons.length = 0;
  }
}
