import { COLORS, ensureFxTextures } from '../utils/fx.js';
import { getEffect } from '../utils/settings.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const RAD2DEG = 180 / Math.PI;

/**
 * Paddle effects, each behind its own setting:
 *  - glow       : pulsing halo + crawling arcs (arcs live in the shared ElectricAura)
 *  - sparks     : a light rim of particles and a few sparks shed while it moves fast
 *  - collision  : a punch + shockwave ring whenever it hits the puck
 * (the motion trail is the shared TrailLayer)
 */
export default class PaddleFx {
  /**
   * @param {Phaser.Scene} scene
   * @param {Phaser.GameObjects.Image} paddle
   * @param {{color:number, aura:import('./electricAura.js').default}} o
   */
  constructor(scene, paddle, { color, aura }) {
    this.scene = scene;
    this.paddle = paddle;
    this.color = color;
    this.speed = 0;
    this.flare = 0;
    this.last = { x: paddle.x, y: paddle.y };
    ensureFxTextures(scene);
    const glow = getEffect('glow'); const spk = getEffect('sparks'); const col = getEffect('collision');
    this.sparksScale = spk.scale; this.hitOn = col.on;

    const r = paddle.displayWidth / 2;
    if (glow.on) {
      this.halo = scene.add.image(paddle.x, paddle.y, 'fx-dot')
        .setTint(color).setBlendMode(Phaser.BlendModes.ADD).setDepth(0).setAlpha(0.4)
        .setDisplaySize(r * 3.8, r * 3.8);
      aura.track(paddle, { color, arcs: 1, level: () => 0.2 + clamp(this.speed / 900, 0, 1) * 0.6 + this.flare });
    }

    if (spk.on) {
      this.rim = scene.add.particles(0, 0, 'fx-dot', {
        speed: { min: 6, max: 22 }, lifespan: 600, frequency: Math.round(60 / spk.scale),
        scale: { start: 0.14, end: 0 }, alpha: { start: 0.8, end: 0 },
        tint: [color, COLORS.electric, color], blendMode: 'ADD',
        emitZone: { type: 'edge', source: new Phaser.Geom.Circle(0, 0, r * 0.97), quantity: 1, seamless: false },
      }).setDepth(0);
      this.rim.startFollow(paddle);
      this.sparks = scene.add.particles(0, 0, 'fx-streak', {
        lifespan: { min: 160, max: 340 }, speed: { min: 40, max: 150 },
        scale: { start: 0.42, end: 0 }, alpha: { start: 1, end: 0 },
        tint: [color, COLORS.white, COLORS.electric], blendMode: 'ADD',
        rotate: { onUpdate: (p) => Math.atan2(p.velocityY, p.velocityX) * RAD2DEG },
        emitting: false,
      }).setDepth(1);
    }
    this.aura = aura;
  }

  /** @param {number} deltaMs  frame time */
  update(deltaMs) {
    const p = this.paddle;
    const dt = Math.max(1, deltaMs) / 1000;
    const sf = this.scene.gameFrame.scaleFactor;
    const dx = p.x - this.last.x; const dy = p.y - this.last.y;
    const inst = Math.sqrt(dx * dx + dy * dy) / dt / sf;           // virtual units / s
    this.speed += (inst - this.speed) * Math.min(1, dt * 12);
    this.last.x = p.x; this.last.y = p.y;
    this.flare = Math.max(0, this.flare - dt * 3.2);

    if (this.halo) {
      this.halo.setPosition(p.x, p.y);
      const pulse = 0.34 + Math.sin(this.scene.time.now / 260) * 0.05;
      this.halo.setAlpha(clamp(pulse + this.speed / 3200 + this.flare * 0.45, 0, 1));
    }

    // a few sparks fly off a really fast-moving paddle
    if (this.sparks && this.speed > 420 && Math.random() < 0.35) {
      const a = Math.random() * Math.PI * 2; const r = p.displayWidth / 2;
      this.sparks.emitParticleAt(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, Math.max(1, Math.round(this.sparksScale * 0.8)));
    }
  }

  /** The paddle just hit the puck. */
  pulse(power = 0.6) {
    this.flare = Math.min(1, 0.5 + power * 0.6);
    if (!this.hitOn) return;
    const p = this.paddle;
    if (!this.punching) {
      this.punching = true;
      const sx = p.scaleX; const sy = p.scaleY;
      this.scene.tweens.add({
        targets: p, scaleX: sx * (1.07 + power * 0.08), scaleY: sy * (1.07 + power * 0.08),
        duration: 70, yoyo: true, ease: 'Quad.easeOut',
        onComplete: () => { p.setScale(sx, sy); this.punching = false; },
      });
    }
    const ring = this.scene.add.image(p.x, p.y, 'fx-ring')
      .setDepth(2).setBlendMode(Phaser.BlendModes.ADD).setTint(this.color).setAlpha(0.8)
      .setDisplaySize(p.displayWidth * 0.9, p.displayWidth * 0.9);
    this.scene.tweens.add({
      targets: ring, displayWidth: p.displayWidth * (1.7 + power), displayHeight: p.displayWidth * (1.7 + power), alpha: 0,
      duration: 280 + power * 100, ease: 'Cubic.easeOut', onComplete: () => ring.destroy(),
    });
  }

  destroy() {
    for (const e of [this.halo, this.rim, this.sparks]) if (e) e.destroy();
  }
}
