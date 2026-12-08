import { quadBezier } from './fxMath.js';
import { canvasTexture, ensureNeonTextures } from './neonTextures.js';
import { getAudio } from '../audio/neonAudio.js';
import { getSettings, getEffect } from './settings.js';

/**
 * Shared visual-effect toolkit (textures, sound, coin flight, bolts).
 * Every texture is generated in code, so there are no new binary assets to ship and
 * the colours stay consistent everywhere.
 */

export const COIN_FRAMES = 12;
export const COLORS = Object.freeze({
  cyan: 0x2fd9ff,
  magenta: 0xff3df0,
  violet: 0x9d47e0,
  electric: 0xbff6ff,      // white-hot electric blue
  lime: 0x7dff9a,
  gold: 0xffc83d,          // coins / prize pool only – never on the table
  goldLight: 0xfff1a8,
  white: 0xffffff,
  red: 0xff4d5e,
  ink: 0x0b0220,
});

/** Respect the OS "reduce motion" setting: fewer particles, no flashing. */
export function reducedMotion() {
  try {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (e) {
    return false;
  }
}

/** State of one effect: { on, level, scale } - see utils/settings.js. */
export const fxOf = (id) => getEffect(id);

/** False when the player turned every effect off. */
export const fxEnabled = () => Object.values(getSettings().effects).some((e) => e.on);

/** Camera shake follows its own toggle and never runs with "reduce motion". */
export const shakeAllowed = () => getEffect('shake').on && !reducedMotion();

/**
 * Particle multiplier for the legacy UI animations (coin bursts, lobby sparkle). They follow the
 * "collision particles" setting but never drop below 0.3x because they carry information.
 */
export function fxScale() {
  return Math.max(0.3, getEffect('collision').scale);
}

/** Creates every generated texture/animation once (safe to call from any scene). */
export function ensureFxTextures(scene) {
  ensureNeonTextures(scene, COLORS);
  // soft round glow
  canvasTexture(scene, 'fx-dot', 64, 64, (c, w, h) => {
    const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.25, 'rgba(255,255,255,0.85)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });

  // thin neon ring (shockwaves)
  canvasTexture(scene, 'fx-ring', 128, 128, (c, w, h) => {
    c.strokeStyle = 'rgba(255,255,255,1)';
    c.lineWidth = 5;
    c.shadowColor = 'rgba(255,255,255,0.9)';
    c.shadowBlur = 10;
    c.beginPath();
    c.arc(w / 2, h / 2, w / 2 - 12, 0, Math.PI * 2);
    c.stroke();
  });

  // confetti chip
  canvasTexture(scene, 'fx-confetti', 14, 8, (c, w, h) => {
    c.fillStyle = '#fff';
    c.fillRect(0, 0, w, h);
  });

  // edge-darkening vignette
  canvasTexture(scene, 'fx-vignette', 256, 256, (c, w, h) => {
    const g = c.createRadialGradient(w / 2, h / 2, w * 0.25, w / 2, h / 2, w * 0.72);
    g.addColorStop(0, 'rgba(8,0,24,0)');
    g.addColorStop(1, 'rgba(8,0,24,0.92)');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });

  // god rays for the winner screen
  canvasTexture(scene, 'fx-rays', 512, 512, (c, w, h) => {
    const rays = 14;
    c.translate(w / 2, h / 2);
    for (let i = 0; i < rays; i++) {
      c.save();
      c.rotate((i / rays) * Math.PI * 2);
      const g = c.createLinearGradient(0, 0, w / 2, 0);
      g.addColorStop(0, 'rgba(255,230,140,0.9)');
      g.addColorStop(1, 'rgba(255,230,140,0)');
      c.fillStyle = g;
      c.beginPath();
      c.moveTo(0, 0);
      c.arc(0, 0, w / 2, -Math.PI / rays / 2.2, Math.PI / rays / 2.2);
      c.closePath();
      c.fill();
      c.restore();
    }
  });

  // spinning coin: one 64px frame per rotation step
  if (!scene.textures.exists('fx-coin')) {
    const S = 64;
    const tex = scene.textures.createCanvas('fx-coin', S * COIN_FRAMES, S);
    const c = tex.context;
    for (let i = 0; i < COIN_FRAMES; i++) {
      const theta = (i / COIN_FRAMES) * Math.PI * 2;
      const k = Math.max(0.14, Math.abs(Math.cos(theta)));  // never fully edge-on: a sliver of rim stays visible
      c.save();
      c.translate(i * S + S / 2, S / 2);
      c.scale(k, 1);
      // rim
      let g = c.createLinearGradient(-S / 2, -S / 2, S / 2, S / 2);
      g.addColorStop(0, '#fff3a8'); g.addColorStop(0.5, '#e8a317'); g.addColorStop(1, '#a8680a');
      c.fillStyle = g;
      c.beginPath(); c.arc(0, 0, S / 2 - 3, 0, Math.PI * 2); c.fill();
      // face
      g = c.createRadialGradient(-6, -8, 2, 0, 0, S / 2 - 8);
      g.addColorStop(0, '#fff6bf'); g.addColorStop(0.6, '#ffc83d'); g.addColorStop(1, '#d98e0b');
      c.fillStyle = g;
      c.beginPath(); c.arc(0, 0, S / 2 - 8, 0, Math.PI * 2); c.fill();
      // inner ring + star (only on the faces, i.e. when not edge-on)
      c.strokeStyle = 'rgba(150,90,5,0.75)'; c.lineWidth = 2;
      c.beginPath(); c.arc(0, 0, S / 2 - 13, 0, Math.PI * 2); c.stroke();
      if (Math.cos(theta) > 0) {
        c.fillStyle = 'rgba(150,90,5,0.85)';
        c.beginPath();
        for (let p = 0; p < 10; p++) {
          const r = p % 2 ? 6 : 13;
          const a = -Math.PI / 2 + (p * Math.PI) / 5;
          c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        }
        c.closePath(); c.fill();
      }
      // specular glint
      c.fillStyle = 'rgba(255,255,255,0.55)';
      c.beginPath(); c.ellipse(-10, -12, 6, 3, -0.7, 0, Math.PI * 2); c.fill();
      c.restore();
      tex.add(i, 0, i * S, 0, S, S);
    }
    tex.refresh();
  }
  if (!scene.anims.exists('fx-coin-spin')) {
    scene.anims.create({
      key: 'fx-coin-spin',
      frames: Array.from({ length: COIN_FRAMES }, (_, i) => ({ key: 'fx-coin', frame: i })),
      frameRate: 18,
      repeat: -1,
    });
  }
}

/** Circular avatar texture cut from a loaded image (so it can be placed without masks). */
export function ensureCircleTexture(scene, key, sourceKey, size = 128) {
  if (scene.textures.exists(key)) return key;
  const src = scene.textures.get(sourceKey).getSourceImage();
  canvasTexture(scene, key, size, size, (c, w, h) => {
    c.save();
    c.beginPath(); c.arc(w / 2, h / 2, w / 2, 0, Math.PI * 2); c.clip();
    // "cover" fit
    const r = Math.max(w / src.width, h / src.height);
    c.drawImage(src, (w - src.width * r) / 2, (h - src.height * r) / 2, src.width * r, src.height * r);
    c.restore();
  });
  return key;
}

/** Waits (max `timeoutMs`) for a web font so the first frame is not drawn in a fallback face. */
export async function fontsReady(spec = '700 20px Tomorrow', timeoutMs = 800) {
  if (!document.fonts || !document.fonts.load) return;
  await Promise.race([
    document.fonts.load(spec).catch(() => {}),
    new Promise((r) => setTimeout(r, timeoutMs)),
  ]);
}

/**
 * Tiny synthesised sound effects (no audio files). Silently does nothing while the browser
 * still keeps audio locked.
 * notes: [{ f: Hz, at: s, d: s }]
 */
export function playTone(scene, notes, { type = 'triangle', gain = 0.12 } = {}) {
  const ctx = scene.sound && scene.sound.context;
  if (!ctx || ctx.state !== 'running' || scene.sound.mute) return;
  const t0 = ctx.currentTime;
  for (const n of notes) {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = type;
    osc.frequency.value = n.f;
    amp.gain.setValueAtTime(0.0001, t0 + n.at);
    amp.gain.exponentialRampToValueAtTime(gain, t0 + n.at + 0.01);
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + n.d);
    osc.connect(amp).connect(ctx.destination);
    osc.start(t0 + n.at);
    osc.stop(t0 + n.at + n.d + 0.02);
  }
}
// Coin / result sounds come from the shared neon audio engine (volume, mute and limiter apply).
export const sfxCoin = (scene, pitch = 1) => getAudio(scene).coin(pitch);
export const sfxFail = (scene) => getAudio(scene).lose();
export const sfxWin = (scene) => getAudio(scene).win();

/**
 * Draws a glowing bolt: wide soft stroke underneath, bright thin core on top.
 * @param {Phaser.GameObjects.Graphics} g
 * @param {{x:number,y:number}[]} pts  screen-space points
 */
export function drawBolt(g, pts, { color = COLORS.cyan, width = 2, alpha = 1, lite = false } = {}) {
  const trace = () => {
    g.beginPath();
    g.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y);
    g.strokePath();
  };
  const core = Math.max(1.6, width);           // never thinner than a crisp pixel line, whatever the table scale
  if (!lite) { g.lineStyle(core * 6, color, 0.2 * alpha); trace(); }       // lite skips the widest glow pass
  g.lineStyle(core * 3, color, 0.45 * alpha); trace();
  g.lineStyle(core, 0xffffff, 1 * alpha); trace();
}

/**
 * Coins that fly from `from` to `to` along a curve, spinning, with a sparkle trail.
 * Resolves once the last coin has landed. Everything is owned by `scene`, so it is cleaned up
 * automatically when the scene shuts down.
 *
 * @param {Phaser.Scene} scene
 * @param {object} o
 * @param {{x:number,y:number}} o.from
 * @param {{x:number,y:number}} o.to
 * @param {number} o.count
 * @param {number} [o.duration=800]  flight time per coin
 * @param {number} [o.stagger=70]    delay between coins
 * @param {number} [o.size=34]       coin diameter in px
 * @param {number} [o.depth=50]
 * @param {number} [o.bend=-90]      curve height (negative = bows upward)
 * @param {(i:number, pos:{x:number,y:number})=>void} [o.onLand]
 */
export function flyCoins(scene, { from, to, count, duration = 800, stagger = 70, size = 34, depth = 50, bend = -90, onLand }) {
  return new Promise((resolve) => {
    if (!count || count <= 0) { resolve(); return; }
    ensureFxTextures(scene);
    const trail = scene.add.particles(0, 0, 'fx-dot', {
      lifespan: 380,
      scale: { start: 0.32, end: 0 },
      alpha: { start: 0.9, end: 0 },
      tint: [COLORS.gold, COLORS.goldLight],
      blendMode: 'ADD',
      emitting: false,
    }).setDepth(depth - 1);

    const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 + bend };
    let landed = 0;
    for (let i = 0; i < count; i++) {
      const jitter = { x: (Math.random() - 0.5) * 26, y: (Math.random() - 0.5) * 26 };
      const start = { x: from.x + jitter.x, y: from.y + jitter.y };
      const ctrl = { x: mid.x + jitter.x * 2, y: mid.y + jitter.y * 2 };
      const coin = scene.add.sprite(start.x, start.y, 'fx-coin', 0).setDepth(depth).setDisplaySize(size, size).setAlpha(0);
      coin.play({ key: 'fx-coin-spin', startFrame: Math.floor(Math.random() * COIN_FRAMES) });

      scene.tweens.addCounter({
        from: 0, to: 1, duration, delay: i * stagger, ease: 'Cubic.easeIn',
        onStart: () => coin.setAlpha(1),
        onUpdate: (tw) => {
          const t = tw.getValue();
          const p = quadBezier(t, start, ctrl, to);
          coin.setPosition(p.x, p.y);
          coin.setDisplaySize(size * (1 + Math.sin(Math.PI * t) * 0.35 - t * 0.25), size * (1 + Math.sin(Math.PI * t) * 0.35 - t * 0.25));
          trail.emitParticleAt(p.x, p.y, 1);
        },
        onComplete: () => {
          const p = { x: coin.x, y: coin.y };
          coin.destroy();
          landed++;
          if (onLand) onLand(landed - 1, p);
          if (landed === count) {
            // let the last trail particles die before removing the emitter
            scene.time.delayedCall(450, () => trail.destroy());
            resolve();
          }
        },
      });
    }
  });
}
