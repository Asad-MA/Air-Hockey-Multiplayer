import {
  COLORS, COIN_FRAMES, ensureFxTextures, flyCoins, fxScale, reducedMotion, sfxCoin, sfxFail, sfxWin,
} from '../utils/fx.js';
import { coinBurstCount, formatCoins, payoutFor } from '../utils/fxMath.js';

const FONT = 'Tomorrow, Roboto, sans-serif';
const css = (hex) => `#${hex.toString(16).padStart(6, '0')}`;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function chamfer(x, y, w, h, c) {
  return [
    { x: x + c, y }, { x: x + w, y }, { x: x + w, y: y + h - c },
    { x: x + w - c, y: y + h }, { x, y: y + h }, { x, y: y + c },
  ];
}

/**
 * Result screen.
 *   win  : god rays, confetti, animated WIN label, reward counting up with coins flying into it
 *   lose : dark red mood, falling ash, shaken LOSE label, the entry fee is lost (coins drop away)
 *   draw : calm, nothing moves
 * `data.result` = { result: 'win'|'lose'|'draw', scores, goals?, reason?, message?, entryFee?, reward? }
 */
export default class GameOver extends Phaser.Scene {
  constructor() {
    super({ key: 'GameOver' });
  }

  init(data) {
    console.log('Game Over Data:', data);
    this.data0 = data;
    this.result = data.result;
    this.fast = !!data.instant;            // re-layout after a resize: no intro animation
  }

  preload() {
    this.players = this.scene.get('PlayerJoinScene').players;
  }

  /* ───────────────────────── helpers ───────────────────────── */

  t(ms) { return this.fast ? 0 : ms; }
  get outcome() { return this.result.result; }

  /** My goals / opponent goals. Prefer the side-keyed numbers; names can collide. */
  scoresPair() {
    const r = this.result;
    const me = this.players[0] || {};
    const opp = this.players[1] || {};
    if (r.goals && typeof me.isHost === 'boolean') {
      return me.isHost ? [r.goals.host, r.goals.guest] : [r.goals.guest, r.goals.host];
    }
    const s = r.scores || {};
    return [s[me.name] ?? 0, s[opp.name] ?? 0];
  }

  /* ───────────────────────── build ───────────────────────── */

  create() {
    ensureFxTextures(this);
    this.fxs = fxScale();
    // Short screens (phone in landscape): lay out for a 640px-high design and zoom the camera out to fit.
    const k = clamp(this.scale.height / 640, 0.55, 1);
    this.cameras.main.setZoom(k);
    const W = this.scale.width / k;
    const H = this.scale.height / k;
    this.cameras.main.centerOn(W / 2, H / 2);
    const out = this.outcome;
    const isWin = out === 'win';
    const isLose = out === 'lose';
    const accent = isWin ? COLORS.gold : isLose ? COLORS.red : COLORS.cyan;
    const [myGoals, oppGoals] = this.scoresPair();
    const me = this.players[0] || { name: 'YOU' };
    const opp = this.players[1] || { name: 'OPPONENT' };
    const payout = payoutFor(out, { entryFee: this.result.entryFee || 0, reward: this.result.reward || 0 });

    // ---- backdrop -------------------------------------------------------
    const dim = this.add.rectangle(0, 0, W, H, 0x05010f, 0).setOrigin(0).setDepth(0).setInteractive(); // also swallows clicks to the game below
    this.tweens.add({ targets: dim, fillAlpha: 0.86, duration: this.t(450) });
    if (isLose) {
      const red = this.add.rectangle(0, 0, W, H, 0x4a0012, 0).setOrigin(0).setDepth(1).setBlendMode(Phaser.BlendModes.ADD);
      this.tweens.add({ targets: red, fillAlpha: 0.28, duration: this.t(900) });
    }
    this.add.image(W / 2, H / 2, 'fx-vignette').setDisplaySize(W * 1.05, H * 1.05).setDepth(90);

    if (isWin) this.buildRays(W, H);
    const labelY = Math.max(110, H * 0.24);
    this.labelY = labelY;

    // ---- label ----------------------------------------------------------
    this.buildLabel(W, labelY, out, accent);

    // ---- mood particles -------------------------------------------------
    if (!reducedMotion()) {
      if (isWin) this.confetti(W, H);
      if (isLose) this.ash(W, H);
    }

    // ---- scores ---------------------------------------------------------
    const scoreY = labelY + clamp(H * 0.2, 90, 150);
    this.buildScores(W, scoreY, me.name, opp.name, myGoals, oppGoals, accent);

    // ---- reason (forfeit / abandoned ...) -------------------------------
    let nextY = scoreY + 78;
    if (this.result.message) {
      const msg = this.add.text(W / 2, nextY, this.result.message, {
        fontFamily: FONT, fontStyle: '600', fontSize: '14px', color: '#ffd166', align: 'center', wordWrap: { width: Math.min(W - 40, 440) },
      }).setOrigin(0.5, 0).setDepth(20).setAlpha(0);
      this.tweens.add({ targets: msg, alpha: 1, duration: this.t(400), delay: this.t(1000) });
      nextY += msg.height + 14;
    }

    // ---- coins ----------------------------------------------------------
    const pts = this.points(myGoals, oppGoals);
    const panelY = nextY + 66;
    this.buildReward(W, panelY, payout, pts, isWin, isLose);

    // ---- button ---------------------------------------------------------
    this.buildButton(W, Math.min(H - 70, panelY + 150));

    // ---- sound ----------------------------------------------------------
    if (!this.fast) {
      if (isWin) sfxWin(this); else if (isLose) sfxFail(this);
    }
  }

  points(g, c) {
    return g * 20 - c * 10 + (g - c) * 5;      // same formula the old screen used
  }

  /* ───────────────────────── pieces ───────────────────────── */

  buildRays(W, H) {
    const size = Math.max(W, H) * 1.6;
    const rays = this.add.image(W / 2, Math.max(110, H * 0.24), 'fx-rays')
      .setDisplaySize(size, size).setDepth(2).setAlpha(0).setBlendMode(Phaser.BlendModes.ADD);
    this.tweens.add({ targets: rays, alpha: 0.38, duration: this.t(800) });
    if (!reducedMotion()) this.tweens.add({ targets: rays, angle: 360, duration: 26000, repeat: -1 });
  }

  buildLabel(W, y, out, accent) {
    const maxW = Math.min(W * 0.92, 560);
    if (out === 'draw') {
      const t = this.add.text(W / 2, y, 'DRAW', {
        fontFamily: FONT, fontStyle: '800', fontSize: `${Math.round(clamp(W * 0.14, 52, 96))}px`, color: '#e6f7ff', letterSpacing: 10,
      }).setOrigin(0.5).setDepth(10).setShadow(0, 0, css(COLORS.cyan), 22, true, true).setAlpha(0).setScale(1.5);
      this.tweens.add({ targets: t, alpha: 1, scale: 1, duration: this.t(520), ease: 'Back.easeOut', delay: this.t(300) });
      return;
    }

    const key = out === 'win' ? 'winner' : 'loser';
    const frames = out === 'win' ? 3 : 4;
    if (!this.anims.exists(key)) {
      this.anims.create({ key, frames: this.anims.generateFrameNumbers(key, { start: 0, end: frames - 1 }), frameRate: out === 'win' ? 7 : 6, repeat: 0 });
    }
    // the star sits left of the lettering inside the frame: nudge so the word, not the star, is optically centred
    const nudge = -0.05 * maxW;
    const label = this.add.sprite(W / 2 + nudge, y, key, this.fast ? frames - 1 : 0).setDepth(10).setAlpha(0);
    const scale = maxW / 484;
    label.setScale(scale * (out === 'win' ? 1.7 : 1.15));
    if (out === 'lose') label.setTint(0xff9aa8);

    // glow plate under the label so it separates from the background
    const glow = this.add.image(W / 2, y, 'fx-dot').setTint(accent).setAlpha(0).setDepth(9).setBlendMode(Phaser.BlendModes.ADD).setDisplaySize(maxW * 1.3, 250 * scale * 1.6);
    this.tweens.add({ targets: glow, alpha: out === 'win' ? 0.5 : 0.35, duration: this.t(700), delay: this.t(200) });

    if (out === 'win') {
      // slams in, overshoots, settles; then a gentle breathing glow
      this.tweens.add({ targets: label, alpha: 1, duration: this.t(200), delay: this.t(300) });
      this.tweens.add({
        targets: label, scale, duration: this.t(650), ease: 'Back.easeOut', delay: this.t(300),
        onStart: () => { if (!this.fast) label.play(key); },
        onComplete: () => {
          if (reducedMotion()) return;
          this.tweens.add({ targets: label, scale: scale * 1.04, duration: 900, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
          this.tweens.add({ targets: glow, alpha: 0.28, duration: 900, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
        },
      });
      if (!this.fast && !reducedMotion()) this.cameras.main.flash(380, 255, 220, 120);
    } else {
      // drops in heavy, a hard shake, then sags slightly
      label.y = y - 70;
      this.tweens.add({ targets: label, alpha: 1, y, duration: this.t(520), ease: 'Bounce.easeOut', delay: this.t(300), onStart: () => { if (!this.fast) label.play(key); } });
      if (!this.fast && !reducedMotion()) {
        this.time.delayedCall(820, () => this.cameras.main.shake(380, 0.006));
        this.tweens.add({ targets: label, angle: { from: -2, to: 2 }, duration: 1600, yoyo: true, repeat: -1, ease: 'Sine.easeInOut', delay: 1400 });
      }
    }
  }

  confetti(W, H) {
    const colors = [COLORS.gold, COLORS.cyan, COLORS.magenta, 0x7dff9a, COLORS.white];
    const burst = (x, y, n) => this.add.particles(x, y, 'fx-confetti', {
      lifespan: 3200, speed: { min: 180, max: 520 }, angle: { min: 215, max: 325 }, gravityY: 520,
      rotate: { min: 0, max: 360 }, scaleX: { start: 1, end: 0.2 }, scaleY: { start: 1, end: 1 }, alpha: { start: 1, end: 0, ease: 'Quad.easeIn' },
      tint: colors, emitting: false,
    }).setDepth(30).explode(Math.round(n * this.fxs));
    if (this.fast) return;
    this.time.delayedCall(350, () => { burst(W * 0.2, H * 0.72, 46); burst(W * 0.8, H * 0.72, 46); });
    // a slow rain of confetti from above
    this.add.particles(0, 0, 'fx-confetti', {
      x: { min: 0, max: W }, y: -10, lifespan: 5200, speedY: { min: 70, max: 160 }, speedX: { min: -40, max: 40 },
      rotate: { min: 0, max: 360 }, alpha: { start: 0.9, end: 0 }, tint: colors, frequency: 120 / this.fxs, quantity: 1, delay: 900,
    }).setDepth(29);
  }

  ash(W, H) {
    this.add.particles(0, 0, 'fx-dot', {
      x: { min: 0, max: W }, y: -10, lifespan: 6500, speedY: { min: 30, max: 80 }, speedX: { min: -14, max: 14 },
      scale: { start: 0.16, end: 0.04 }, alpha: { start: 0.55, end: 0 }, tint: [0x9aa4c7, 0x6b7494, 0xc47a86],
      frequency: 90 / this.fxs, quantity: 1,
    }).setDepth(29);
  }

  buildScores(W, y, myName, oppName, myGoals, oppGoals, accent) {
    const gap = clamp(W * 0.18, 70, 130);
    const num = (x, v, color) => {
      const t = this.add.text(x, y, '0', { fontFamily: FONT, fontStyle: '800', fontSize: '54px', color }).setOrigin(0.5).setDepth(20).setAlpha(0).setShadow(0, 0, color, 14, true, true);
      this.tweens.add({ targets: t, alpha: 1, duration: this.t(300), delay: this.t(850) });
      this.countUp(t, v, 700, 900);
      return t;
    };
    const name = (x, text, color) => {
      const t = this.add.text(x, y + 44, String(text).toUpperCase(), { fontFamily: FONT, fontStyle: '700', fontSize: '12px', color, letterSpacing: 2, align: 'center', wordWrap: { width: gap * 1.6 } }).setOrigin(0.5, 0).setDepth(20).setAlpha(0);
      this.tweens.add({ targets: t, alpha: 1, duration: this.t(300), delay: this.t(900) });
    };
    num(W / 2 - gap, myGoals, css(COLORS.cyan));
    num(W / 2 + gap, oppGoals, css(COLORS.magenta));
    const colon = this.add.text(W / 2, y - 2, ':', { fontFamily: FONT, fontStyle: '800', fontSize: '48px', color: css(accent) }).setOrigin(0.5).setDepth(20).setAlpha(0);
    this.tweens.add({ targets: colon, alpha: 0.9, duration: this.t(300), delay: this.t(850) });
    name(W / 2 - gap, `${myName} (YOU)`, css(COLORS.cyan));
    name(W / 2 + gap, oppName, css(COLORS.magenta));
  }

  /** Counts a text from 0 to `to`; formatted with thousands separators and a sign when asked. */
  countUp(textObj, to, duration, delay, { signed = false, suffix = '' } = {}) {
    const fmt = (v) => formatCoins(v, { signed }) + suffix;
    if (this.fast || to === 0) { textObj.setText(fmt(to)); return; }
    textObj.setText(fmt(0));
    this.tweens.addCounter({ from: 0, to, duration, delay, ease: 'Cubic.easeOut', onUpdate: (tw) => textObj.setText(fmt(Math.round(tw.getValue()))) });
  }

  buildReward(W, y, payout, points, isWin, isLose) {
    const delayMs = this.t(1500);
    const w = Math.min(W - 40, 340), h = 86;
    const color = isWin ? COLORS.gold : isLose ? COLORS.red : COLORS.cyan;
    const root = this.add.container(W / 2, y).setDepth(25).setAlpha(0).setScale(0.85);
    const g = this.add.graphics();
    const poly = chamfer(-w / 2, -h / 2, w, h, 14);
    g.fillStyle(0x140a33, 0.94); g.fillPoints(poly, true);
    g.lineStyle(2, color, 1); g.strokePoints(poly, true);
    const halo = this.add.image(0, 0, 'fx-dot').setTint(color).setAlpha(isLose ? 0.15 : 0.3).setBlendMode(Phaser.BlendModes.ADD).setDisplaySize(w * 1.6, h * 2.4);
    const coin = this.add.sprite(-w / 2 + 44, 0, 'fx-coin', 0).setDisplaySize(52, 52);
    const label = this.add.text(-w / 2 + 84, -22, isWin ? 'REWARD' : isLose ? 'ENTRY FEE LOST' : 'NO COINS MOVED', { fontFamily: FONT, fontStyle: '700', fontSize: '11px', color: '#c9b8ff', letterSpacing: 3 }).setOrigin(0, 0.5);
    const value = this.add.text(-w / 2 + 84, 8, '0', { fontFamily: FONT, fontStyle: '800', fontSize: '34px', color: css(color) }).setOrigin(0, 0.5).setShadow(0, 0, css(color), 12, true, true);
    root.add([halo, g, coin, label, value]);
    if (isLose) coin.setTint(0x8a6a6a);

    const ptsText = this.add.text(W / 2, y + h / 2 + 18, '', { fontFamily: FONT, fontStyle: '600', fontSize: '13px', color: '#c9b8ff', letterSpacing: 1 }).setOrigin(0.5).setDepth(25).setAlpha(0);

    this.tweens.add({ targets: root, alpha: 1, scale: 1, duration: this.t(420), ease: 'Back.easeOut', delay: delayMs });
    this.tweens.add({ targets: ptsText, alpha: 1, duration: this.t(300), delay: delayMs + this.t(500) });
    this.countUp(ptsText, points, 800, delayMs + 500, { signed: true, suffix: ' POINTS' });
    if (isWin) coin.play('fx-coin-spin');

    this.time.delayedCall(delayMs + this.t(350), () => {
      this.countUp(value, payout, 1100, 0, { signed: payout !== 0 });
      if (this.fast) return;
      if (isWin && payout > 0) this.rewardCoins(W, y, root, coin);
      else if (isLose && payout < 0) this.loseCoins(W, y, w);
    });
  }

  /** Coins pour from the WIN label into the reward panel. */
  rewardCoins(W, y, root, coinIcon) {
    const count = Math.round(coinBurstCount(this.result.reward) * (reducedMotion() ? 0.5 : 1));
    const target = { x: root.x + coinIcon.x, y: root.y };
    const from = { x: W / 2, y: this.labelY + 30 };
    const spark = this.add.particles(0, 0, 'fx-dot', {
      lifespan: 500, speed: { min: 60, max: 220 }, scale: { start: 0.3, end: 0 }, alpha: { start: 1, end: 0 },
      tint: [COLORS.gold, COLORS.goldLight, COLORS.white], blendMode: 'ADD', emitting: false,
    }).setDepth(60);
    let landed = 0;
    flyCoins(this, {
      from, to: target, count, stagger: 80, duration: 850, size: 36, depth: 50, bend: -60,
      onLand: (i, pos) => {
        landed++;
        spark.explode(Math.max(2, Math.round(5 * this.fxs)), pos.x, pos.y);
        this.tweens.add({ targets: root, scale: 1.05, duration: 60, yoyo: true });
        sfxCoin(this, 1 + landed * 0.04);
      },
    }).then(() => this.time.delayedCall(700, () => spark.destroy()));
  }

  /** The fee is gone: coins tumble out of the panel and fade. */
  loseCoins(W, y, panelW) {
    const count = Math.round(coinBurstCount(this.result.entryFee) * 0.6);
    for (let i = 0; i < count; i++) {
      const x = W / 2 - panelW / 2 + 44 + (Math.random() - 0.5) * 24;
      const c = this.add.sprite(x, y, 'fx-coin', Math.floor(Math.random() * COIN_FRAMES)).setDisplaySize(28, 28).setDepth(24).setTint(0x9a7a7a);
      c.play({ key: 'fx-coin-spin', startFrame: Math.floor(Math.random() * COIN_FRAMES) });
      this.tweens.add({
        targets: c, x: x + (Math.random() - 0.5) * 140, y: y + 190 + Math.random() * 80, alpha: 0, angle: (Math.random() - 0.5) * 200,
        duration: 1100 + Math.random() * 500, delay: i * 90, ease: 'Quad.easeIn', onComplete: () => c.destroy(),
      });
    }
  }

  buildButton(W, y) {
    const bw = 230, bh = 50;
    const root = this.add.container(W / 2, y).setDepth(30).setAlpha(0);
    const g = this.add.graphics();
    const draw = (hover) => {
      g.clear();
      const poly = chamfer(-bw / 2, -bh / 2, bw, bh, 12);
      g.fillGradientStyle(hover ? 0xff9a7a : 0xff7e5f, hover ? 0xff9a7a : 0xff7e5f, hover ? 0xffc78f : 0xfeb47b, hover ? 0xffc78f : 0xfeb47b, 1);
      g.fillPoints(poly, true);
      g.lineStyle(2, 0xffffff, hover ? 0.9 : 0.35); g.strokePoints(poly, true);
    };
    draw(false);
    const text = this.add.text(0, 0, 'BACK TO LOBBY', { fontFamily: FONT, fontStyle: '800', fontSize: '18px', color: '#ffffff', letterSpacing: 2 }).setOrigin(0.5).setShadow(0, 2, '#7a2b12', 4, false, true);
    root.add([g, text]);
    root.setSize(bw, bh).setInteractive({ useHandCursor: true });
    root.on('pointerover', () => { draw(true); this.tweens.add({ targets: root, scale: 1.04, duration: 100 }); });
    root.on('pointerout', () => { draw(false); this.tweens.add({ targets: root, scale: 1, duration: 100 }); });
    root.on('pointerdown', () => { root.setScale(0.97); });
    root.on('pointerup', () => { window.location.href = '/'; });
    this.tweens.add({ targets: root, alpha: 1, y: { from: y + 16, to: y }, duration: this.t(420), ease: 'Cubic.easeOut', delay: this.t(2300) });
  }

  /** The overlay is laid out for the size it was created at: rebuild (without replaying the intro) on resize. */
  resize() {
    if (!this.scene.isActive()) return;
    this.scene.restart({ ...this.data0, instant: true });
  }
}
