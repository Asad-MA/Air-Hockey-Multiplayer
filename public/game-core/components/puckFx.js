import { ensureFxTextures, fxScale, COLORS } from '../utils/fx.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const PADDLE_TINTS = [COLORS.gold, COLORS.goldLight, COLORS.magenta, 0x6ecefd];
const WALL_TINTS = [COLORS.cyan, COLORS.white, 0x6ecefd];

/**
 * Particle effects for the puck, built the same way as the paddle glow (neon `trail` ring particles):
 *  - glow   : a ring of particles around the puck, always on (like the paddles)
 *  - trail  : a comet tail that only appears while the puck is moving fast
 *  - hit()  : a particle burst + expanding shockwave at every collision, strength follows impact speed
 */
export default class PuckFx {
  constructor(scene, puck) {
    this.scene = scene;
    this.puck = puck;
    this.scale = fxScale();
    ensureFxTextures(scene);

    const r = puck.displayWidth / 2;
    // same recipe as the paddle glow in Game.create(), sized for the puck
    this.glow = scene.add.particles(0, 0, 'trail', {
      speed: 22,
      lifespan: 800,
      frequency: 14,
      scale: { start: 0.12, end: 0 },
      blendMode: 'ADD',
      tint: [COLORS.cyan, COLORS.magenta],
      emitZone: { type: 'edge', source: new Phaser.Geom.Circle(0, 0, r), quantity: 60, seamless: false },
    }).setDepth(0);
    this.glow.startFollow(puck);

    this.trail = scene.add.particles(0, 0, 'fx-dot', {
      lifespan: 340,
      frequency: 16,
      scale: { start: 0.42, end: 0 },
      alpha: { start: 0.55, end: 0 },
      tint: [COLORS.cyan, COLORS.magenta],
      blendMode: 'ADD',
      emitting: false,
    }).setDepth(0);
    this.trail.startFollow(puck);

    // One burst set per surface, because an emitter's tint list is fixed at creation:
    // neon rings (same texture as the paddle glow) + fast hot sparks.
    this.burst = {
      p: this.makeBurst(PADDLE_TINTS),
      w: this.makeBurst(WALL_TINTS),
    };
  }

  makeBurst(tints) {
    const rings = this.scene.add.particles(0, 0, 'trail', {
      lifespan: { min: 380, max: 800 },
      speed: { min: 60, max: 220 },
      scale: { start: 0.2, end: 0 },
      alpha: { start: 1, end: 0 },
      tint: tints,
      blendMode: 'ADD',
      emitting: false,
    }).setDepth(2);
    const sparks = this.scene.add.particles(0, 0, 'fx-dot', {
      lifespan: { min: 200, max: 480 },
      speed: { min: 110, max: 380 },
      scale: { start: 0.24, end: 0 },
      alpha: { start: 1, end: 0 },
      tint: tints,
      blendMode: 'ADD',
      emitting: false,
    }).setDepth(2);
    return { rings, sparks, ring: tints[0] };
  }

  /** Call every frame with the puck speed in virtual units / s. */
  setSpeed(speed) {
    const moving = speed > 140;
    if (moving && !this.trail.emitting) this.trail.start();
    else if (!moving && this.trail.emitting) this.trail.stop();
  }

  /** Hide / show the continuous effects (puck is gone after a goal and comes back on reset). */
  setActive(on) {
    this.glow.setVisible(on);
    if (on) this.glow.start(); else this.glow.stop();
    if (!on) this.trail.stop();
  }

  /**
   * @param {'p'|'w'} kind  paddle or wall
   * @param {{x:number,y:number}} at  screen position
   * @param {number} s  impact speed (virtual units / s)
   */
  hit(kind, at, s = 300) {
    const power = clamp(s / 700, 0.15, 1);
    const set = this.burst[kind] || this.burst.w;
    const n = (v) => Math.max(1, Math.round(v * this.scale));

    set.rings.explode(n(5 + power * 11), at.x, at.y);
    set.sparks.explode(n(8 + power * 18), at.x, at.y);

    // shockwave: one expanding neon ring
    const ring = this.scene.add.image(at.x, at.y, 'fx-ring')
      .setDepth(2).setBlendMode(Phaser.BlendModes.ADD).setTint(set.ring).setAlpha(0.9).setScale(0.12);
    this.scene.tweens.add({
      targets: ring,
      scale: 0.5 + power * 0.9,
      alpha: 0,
      duration: 260 + power * 160,
      ease: 'Cubic.easeOut',
      onComplete: () => ring.destroy(),
    });
  }

  destroy() {
    for (const e of [this.glow, this.trail]) e.destroy();
    for (const set of Object.values(this.burst)) { set.rings.destroy(); set.sparks.destroy(); }
  }
}
