import { COLORS, ensureFxTextures, fxScale } from '../utils/fx.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Electric look of one paddle: a pulsing halo, a ring of glowing particles on the rim, sparks that
 * are shed while it moves, crawling arcs (via the shared ElectricAura) and a punch + shockwave
 * whenever it hits the puck.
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
    this.fx = fxScale();
    this.speed = 0;
    this.flare = 0;
    this.last = { x: paddle.x, y: paddle.y };
    ensureFxTextures(scene);

    const r = paddle.displayWidth / 2;
    this.halo = scene.add.image(paddle.x, paddle.y, 'fx-dot')
      .setTint(color).setBlendMode(Phaser.BlendModes.ADD).setDepth(0).setAlpha(0.5)
      .setDisplaySize(r * 4.2, r * 4.2);

    this.rim = scene.add.particles(0, 0, 'fx-dot', {
      speed: { min: 8, max: 28 },
      lifespan: 700,
      frequency: Math.round(26 / this.fx),
      scale: { start: 0.16, end: 0 },
      alpha: { start: 0.9, end: 0 },
      tint: [color, COLORS.electric, color],
      blendMode: 'ADD',
      emitZone: { type: 'edge', source: new Phaser.Geom.Circle(0, 0, r * 0.97), quantity: 1, seamless: false },
    }).setDepth(0);
    this.rim.startFollow(paddle);

    this.sparks = scene.add.particles(0, 0, 'fx-streak', {
      lifespan: { min: 180, max: 420 },
      speed: { min: 50, max: 190 },
      scale: { start: 0.55, end: 0 },
      alpha: { start: 1, end: 0 },
      tint: [color, COLORS.white, COLORS.electric],
      blendMode: 'ADD',
      rotate: { onUpdate: (p) => Phaser.Math.RadToDeg(Math.atan2(p.velocityY, p.velocityX)) },
      emitting: false,
    }).setDepth(1);

    this.aura = aura;
    aura.track(paddle, { color, arcs: 2, level: () => 0.25 + clamp(this.speed / 900, 0, 1) * 0.75 + this.flare });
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

    this.halo.setPosition(p.x, p.y);
    const pulse = 0.42 + Math.sin(this.scene.time.now / 260) * 0.06;
    this.halo.setAlpha(clamp(pulse + this.speed / 2600 + this.flare * 0.5, 0, 1));

    // sparks fly off a fast-moving paddle
    if (this.speed > 160) {
      const n = Math.round(clamp(this.speed / 400, 0.5, 3) * this.fx);
      if (n > 0 && Math.random() < 0.7) {
        const a = Math.random() * Math.PI * 2; const r = p.displayWidth / 2;
        this.sparks.emitParticleAt(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, n);
      }
    }
  }

  /** The paddle just hit the puck. */
  pulse(power = 0.6) {
    this.flare = Math.min(1, 0.5 + power * 0.6);
    const p = this.paddle;
    if (!this.punching) {
      this.punching = true;
      const sx = p.scaleX; const sy = p.scaleY;
      this.scene.tweens.add({
        targets: p, scaleX: sx * (1.08 + power * 0.1), scaleY: sy * (1.08 + power * 0.1),
        duration: 70, yoyo: true, ease: 'Quad.easeOut',
        onComplete: () => { p.setScale(sx, sy); this.punching = false; },
      });
    }
    const ring = this.scene.add.image(p.x, p.y, 'fx-ring')
      .setDepth(2).setBlendMode(Phaser.BlendModes.ADD).setTint(this.color).setAlpha(0.9)
      .setDisplaySize(p.displayWidth * 0.9, p.displayWidth * 0.9);
    this.scene.tweens.add({
      targets: ring, displayWidth: p.displayWidth * (1.8 + power), displayHeight: p.displayWidth * (1.8 + power), alpha: 0,
      duration: 300 + power * 120, ease: 'Cubic.easeOut', onComplete: () => ring.destroy(),
    });
  }

  destroy() {
    this.halo.destroy();
    this.rim.destroy();
    this.sparks.destroy();
  }
}
