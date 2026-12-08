import { ensureFxTextures, COLORS } from '../utils/fx.js';
import { getEffect } from '../utils/settings.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const RAD2DEG = 180 / Math.PI;
const streakRotation = { onUpdate: (p) => Math.atan2(p.velocityY, p.velocityX) * RAD2DEG };

/**
 * Puck effects, each behind its own setting:
 *  - glow       : two breathing halos (cyan / magenta) + crawling arcs (arcs live in the shared ElectricAura)
 *  - sparks     : a light rim of glowing particles and a few sparks shed at speed
 *  - collision  : hit() = bouncing spark burst (SparkSystem) + radial lightning + shockwave rings
 * (the motion trail is the shared TrailLayer; collision sparks are the shared SparkSystem)
 */
export default class PuckFx {
  /**
   * @param {Phaser.Scene} scene
   * @param {Phaser.GameObjects.Image} puck
   * @param {{aura: import('./electricAura.js').default, sparks: import('./sparkSystem.js').default}} shared
   */
  constructor(scene, puck, { aura, sparks }) {
    this.scene = scene;
    this.puck = puck;
    this.aura = aura;
    this.sparkSystem = sparks;
    this.level = 0;           // 0..1, how fast the puck is going
    this.flare = 0;           // 0..1, decays after a hit
    ensureFxTextures(scene);
    const glow = getEffect('glow'); const spk = getEffect('sparks'); const col = getEffect('collision');
    this.glowOn = glow.on; this.sparksOn = spk.on; this.hitOn = col.on; this.hitScale = col.scale;

    const r = puck.displayWidth / 2;

    if (this.glowOn) {
      this.haloA = scene.add.image(puck.x, puck.y, 'fx-dot').setTint(COLORS.cyan).setBlendMode(Phaser.BlendModes.ADD).setDepth(0).setDisplaySize(r * 4.4, r * 4.4);
      this.haloB = scene.add.image(puck.x, puck.y, 'fx-dot').setTint(COLORS.magenta).setBlendMode(Phaser.BlendModes.ADD).setDepth(0).setDisplaySize(r * 3.6, r * 3.6);
      const lvl = () => 0.15 + this.level * 0.6 + this.flare;
      aura.track(puck, { color: COLORS.cyan, arcs: 1, level: lvl });
      aura.track(puck, { color: COLORS.magenta, arcs: 1, level: () => lvl() * 0.8 });
    }

    if (this.sparksOn) {
      const k = spk.scale;
      this.rim = scene.add.particles(0, 0, 'fx-dot', {
        speed: { min: 6, max: 20 }, lifespan: 600, frequency: Math.round(36 / k),
        scale: { start: 0.16, end: 0 }, alpha: { start: 0.85, end: 0 },
        tint: [COLORS.cyan, COLORS.magenta, COLORS.electric], blendMode: 'ADD',
        emitZone: { type: 'edge', source: new Phaser.Geom.Circle(0, 0, r * 0.95), quantity: 1, seamless: false },
      }).setDepth(0);
      this.rim.startFollow(puck);
      this.shed = scene.add.particles(0, 0, 'fx-streak', {
        lifespan: { min: 180, max: 360 }, speed: { min: 25, max: 90 },
        scale: { start: 0.4, end: 0 }, alpha: { start: 1, end: 0 },
        tint: [COLORS.white, COLORS.cyan, COLORS.magenta], blendMode: 'ADD', rotate: streakRotation,
        frequency: Math.round(110 / k), emitting: false,
      }).setDepth(1);
      this.shed.startFollow(puck);
    }
  }

  /** Call every frame with the puck speed in virtual units / s. */
  setSpeed(speed) {
    this.level = clamp(speed / 800, 0, 1);
    if (!this.shed) return;
    const moving = speed > 300;                       // sparks only at real speed
    if (moving && !this.shed.emitting) this.shed.start();
    else if (!moving && this.shed.emitting) this.shed.stop();
  }

  /** Per-frame animation (halo breathing, hit flare). */
  update(deltaMs) {
    const dt = Math.max(1, deltaMs) / 1000;
    this.flare = Math.max(0, this.flare - dt * 3);
    if (!this.haloA) return;
    const t = this.scene.time.now / 1000;
    const p = this.puck;
    const vis = p.visible && p.alpha > 0.05;
    this.haloA.setVisible(vis).setPosition(p.x, p.y).setAlpha((0.34 + Math.sin(t * 5.5) * 0.08 + this.level * 0.2 + this.flare * 0.4) * p.alpha);
    this.haloB.setVisible(vis).setPosition(p.x, p.y).setAlpha((0.28 + Math.sin(t * 5.5 + Math.PI) * 0.08 + this.level * 0.16 + this.flare * 0.3) * p.alpha);
  }

  /** Hide / show the continuous effects (the puck is gone after a goal and comes back on reset). */
  setActive(on) {
    if (this.rim) { this.rim.setVisible(on); if (on) this.rim.start(); else { this.rim.stop(); if (this.shed) this.shed.stop(); } }
  }

  /**
   * @param {'p'|'w'} kind  paddle or wall
   * @param {{x:number,y:number}} at  screen position
   * @param {number} s  impact speed (virtual units / s)
   * @param {number} color  neon colour of whatever was hit
   * @param {{x:number,y:number}} [normal]  unit normal pointing away from the surface (sparks fan out around it)
   */
  hit(kind, at, s = 300, color = COLORS.cyan, normal = null) {
    const power = clamp(s / 700, 0.15, 1);
    this.flare = Math.min(1, this.flare + 0.35 + power * 0.35);
    if (!this.hitOn) return;

    this.sparkSystem.burst(at.x, at.y, {
      color, power,
      dirX: normal ? normal.x : 0, dirY: normal ? normal.y : 0, spread: normal ? Math.PI * 1.1 : Math.PI * 2,
    });
    this.aura.burst(at.x, at.y, {
      color, count: 2 + power * 3, length: (kind === 'p' ? 48 : 34) + power * 50, life: 140 + power * 100, width: 1.2 + power * 0.8,
    });

    // shockwave: one coloured ring, plus a white one behind it on strong hits
    const wave = (tint, delay, big) => {
      const ring = this.scene.add.image(at.x, at.y, 'fx-ring')
        .setDepth(2).setBlendMode(Phaser.BlendModes.ADD).setTint(tint).setAlpha(0.9).setScale(0.1);
      this.scene.tweens.add({
        targets: ring, scale: (0.45 + power * 0.8) * big * Math.min(1.3, 0.8 + this.hitScale * 0.25), alpha: 0, delay,
        duration: 240 + power * 160, ease: 'Cubic.easeOut', onComplete: () => ring.destroy(),
      });
    };
    wave(color, 0, 1);
    if (power > 0.55) wave(COLORS.white, 50, 0.7);
  }

  destroy() {
    for (const e of [this.rim, this.shed, this.haloA, this.haloB]) if (e) e.destroy();
  }
}
