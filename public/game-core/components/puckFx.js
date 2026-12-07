import { ensureFxTextures, fxScale, COLORS } from '../utils/fx.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const RAD2DEG = 180 / Math.PI;
const streakRotation = { onUpdate: (p) => Math.atan2(p.velocityY, p.velocityX) * RAD2DEG };

/**
 * Electric plasma effects for the puck:
 *  - halo + rim : pulsing cyan/magenta glow with a ring of glowing particles, always on
 *  - arcs       : lightning crawling around the puck and jumping off it, more of it the faster it flies
 *  - trail      : a comet tail of plasma and shed sparks while the puck is fast
 *  - hit()      : spark burst + radial lightning + double shockwave at every collision, scaled by impact speed
 */
export default class PuckFx {
  /**
   * @param {Phaser.Scene} scene
   * @param {Phaser.GameObjects.Image} puck
   * @param {import('./electricAura.js').default} aura  shared electricity layer
   */
  constructor(scene, puck, aura) {
    this.scene = scene;
    this.puck = puck;
    this.aura = aura;
    this.scale = fxScale();
    this.level = 0;           // 0..1, how fast the puck is going
    this.flare = 0;           // 0..1, decays after a hit
    ensureFxTextures(scene);

    const r = puck.displayWidth / 2;

    // two halos that breathe against each other: cyan and magenta
    this.haloA = scene.add.image(puck.x, puck.y, 'fx-dot').setTint(COLORS.cyan).setBlendMode(Phaser.BlendModes.ADD).setDepth(0).setDisplaySize(r * 5, r * 5);
    this.haloB = scene.add.image(puck.x, puck.y, 'fx-dot').setTint(COLORS.magenta).setBlendMode(Phaser.BlendModes.ADD).setDepth(0).setDisplaySize(r * 4, r * 4);

    this.glow = scene.add.particles(0, 0, 'fx-dot', {
      speed: { min: 8, max: 26 },
      lifespan: 650,
      frequency: Math.round(18 / this.scale),
      scale: { start: 0.2, end: 0 },
      alpha: { start: 0.95, end: 0 },
      tint: [COLORS.cyan, COLORS.magenta, COLORS.electric],
      blendMode: 'ADD',
      emitZone: { type: 'edge', source: new Phaser.Geom.Circle(0, 0, r * 0.95), quantity: 1, seamless: false },
    }).setDepth(0);
    this.glow.startFollow(puck);

    // comet: soft plasma + shed sparks
    this.trail = scene.add.particles(0, 0, 'fx-dot', {
      lifespan: 380,
      frequency: Math.round(14 / this.scale),
      scale: { start: 0.55, end: 0 },
      alpha: { start: 0.6, end: 0 },
      tint: [COLORS.cyan, COLORS.violet, COLORS.magenta],
      blendMode: 'ADD',
      emitting: false,
    }).setDepth(0);
    this.trail.startFollow(puck);

    this.shed = scene.add.particles(0, 0, 'fx-streak', {
      lifespan: { min: 200, max: 420 },
      speed: { min: 30, max: 120 },
      scale: { start: 0.5, end: 0 },
      alpha: { start: 1, end: 0 },
      tint: [COLORS.white, COLORS.cyan, COLORS.magenta],
      blendMode: 'ADD',
      rotate: streakRotation,
      frequency: Math.round(40 / this.scale),
      emitting: false,
    }).setDepth(1);
    this.shed.startFollow(puck);

    // electric arcs: one cyan and one magenta set so the puck crackles in both colours
    const lvl = () => 0.2 + this.level * 0.8 + this.flare;
    aura.track(puck, { color: COLORS.cyan, arcs: 2, level: lvl });
    aura.track(puck, { color: COLORS.magenta, arcs: 1, level: lvl });

    // One burst set per surface colour: an emitter's tint list is fixed at creation.
    this.burst = {};
  }

  burstSet(color) {
    if (this.burst[color]) return this.burst[color];
    const tints = [color, COLORS.white, COLORS.electric];
    const sparks = this.scene.add.particles(0, 0, 'fx-streak', {
      lifespan: { min: 220, max: 560 },
      speed: { min: 130, max: 460 },
      scale: { start: 0.75, end: 0 },
      alpha: { start: 1, end: 0 },
      tint: tints,
      blendMode: 'ADD',
      rotate: streakRotation,
      emitting: false,
    }).setDepth(2);
    const glow = this.scene.add.particles(0, 0, 'fx-dot', {
      lifespan: { min: 300, max: 700 },
      speed: { min: 30, max: 200 },
      scale: { start: 0.3, end: 0 },
      alpha: { start: 0.9, end: 0 },
      tint: [color, COLORS.white],
      blendMode: 'ADD',
      emitting: false,
    }).setDepth(2);
    return (this.burst[color] = { sparks, glow });
  }

  /** Call every frame with the puck speed in virtual units / s. */
  setSpeed(speed) {
    this.level = clamp(speed / 800, 0, 1);
    const moving = speed > 140;
    if (moving && !this.trail.emitting) { this.trail.start(); this.shed.start(); }
    else if (!moving && this.trail.emitting) { this.trail.stop(); this.shed.stop(); }
  }

  /** Per-frame animation (halo breathing, hit flare). */
  update(deltaMs) {
    const dt = Math.max(1, deltaMs) / 1000;
    this.flare = Math.max(0, this.flare - dt * 3);
    const t = this.scene.time.now / 1000;
    const p = this.puck;
    const vis = p.visible && p.alpha > 0.05;
    this.haloA.setVisible(vis).setPosition(p.x, p.y).setAlpha((0.4 + Math.sin(t * 5.5) * 0.1 + this.level * 0.25 + this.flare * 0.4) * p.alpha);
    this.haloB.setVisible(vis).setPosition(p.x, p.y).setAlpha((0.34 + Math.sin(t * 5.5 + Math.PI) * 0.1 + this.level * 0.2 + this.flare * 0.3) * p.alpha);
  }

  /** Hide / show the continuous effects (puck is gone after a goal and comes back on reset). */
  setActive(on) {
    this.glow.setVisible(on);
    if (on) this.glow.start(); else { this.glow.stop(); this.trail.stop(); this.shed.stop(); }
  }

  /**
   * @param {'p'|'w'} kind  paddle or wall
   * @param {{x:number,y:number}} at  screen position
   * @param {number} s  impact speed (virtual units / s)
   * @param {number} color  neon colour of whatever was hit (paddle colour / wall colour)
   */
  hit(kind, at, s = 300, color = COLORS.cyan) {
    const power = clamp(s / 700, 0.15, 1);
    const set = this.burstSet(color);
    const n = (v) => Math.max(1, Math.round(v * this.scale));
    this.flare = Math.min(1, this.flare + 0.4 + power * 0.4);

    set.sparks.explode(n(8 + power * 22), at.x, at.y);
    set.glow.explode(n(4 + power * 8), at.x, at.y);
    this.aura.burst(at.x, at.y, {
      color, count: 3 + power * 6, length: (kind === 'p' ? 55 : 38) + power * 70, life: 150 + power * 120, width: 1.3 + power,
    });

    // shockwave: coloured ring + a white one right behind it for strong hits
    const wave = (tint, delay, big) => {
      const ring = this.scene.add.image(at.x, at.y, 'fx-ring')
        .setDepth(2).setBlendMode(Phaser.BlendModes.ADD).setTint(tint).setAlpha(0.95).setScale(0.1);
      this.scene.tweens.add({
        targets: ring, scale: (0.5 + power * 0.9) * big, alpha: 0, delay,
        duration: 260 + power * 180, ease: 'Cubic.easeOut', onComplete: () => ring.destroy(),
      });
    };
    wave(color, 0, 1);
    if (power > 0.45) wave(COLORS.white, 50, 0.7);
  }

  destroy() {
    for (const e of [this.glow, this.trail, this.shed, this.haloA, this.haloB]) e.destroy();
    for (const set of Object.values(this.burst)) { set.sparks.destroy(); set.glow.destroy(); }
  }
}
