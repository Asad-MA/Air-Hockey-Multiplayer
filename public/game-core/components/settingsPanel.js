import { COLORS } from '../utils/fx.js';
import { getAudio } from '../audio/neonAudio.js';
import { getSettings, updateSettings, onSettingsChange } from '../utils/settings.js';
import { QUALITY_LEVELS, QUALITY_LABELS } from '../utils/fxQuality.js';

const FONT = 'Tomorrow, Roboto, sans-serif';
const css = (hex) => `#${hex.toString(16).padStart(6, '0')}`;

const HINTS = {
  off: 'No particles or electricity. Best performance.',
  normal: 'Light sparks and glow.',
  high: 'Full neon sparks, arcs and screen shake.',
  veryhigh: 'Dense particles and lots of lightning.',
  ultra: 'Maximum particles. Needs a strong device.',
};

/**
 * Modal settings card: visual-effects quality (OFF / NORMAL / HIGH / V.HIGH / ULTRA), music volume,
 * sound-effects volume and mute. Changes apply live and are saved. The match keeps running behind it.
 */
export default class SettingsPanel {
  constructor(scene) {
    this.scene = scene;
    this.audio = getAudio(scene);
    this.isOpen = false;
    this.items = [];
    this.drag = null;
    this.unsub = onSettingsChange(() => this.refresh());
    this.onMove = (p) => { if (this.drag) this.drag.set(p.x); };
    this.onUp = () => {
      if (!this.drag) return;
      if (this.drag.key === 'sfx') { this.audio.hitPaddle(520); }
      this.drag = null;
    };
    this.onEsc = () => { if (this.isOpen) this.close(); };
  }

  build() {
    const s = this.scene;
    const cam = s.cameras.main;
    const z = cam.zoom || 1;
    const W = s.scale.width / z;
    const H = s.scale.height / z;
    const cx = s.scale.width / 2;
    const cy = s.scale.height / 2;
    const pw = Math.min(340, W - 24);
    const ph = 372;
    const left = cx - pw / 2;
    const top = cy - ph / 2;
    const D = 300;
    const add = (o) => { o.setScrollFactor(0); this.items.push(o); return o; };

    // dim backdrop (a tap outside the card closes)
    this.blocker = add(s.add.rectangle(cx, cy, W * 2, H * 2, 0x05010f, 0.72).setDepth(D).setInteractive());
    this.blocker.on('pointerdown', () => this.close());

    const card = add(s.add.graphics().setDepth(D + 1));
    card.fillStyle(COLORS.ink, 0.97); card.fillRoundedRect(left, top, pw, ph, 14);
    card.lineStyle(6, COLORS.cyan, 0.18); card.strokeRoundedRect(left, top, pw, ph, 14);
    card.lineStyle(2, COLORS.cyan, 0.95); card.strokeRoundedRect(left, top, pw, ph, 14);
    const cardHit = add(s.add.rectangle(cx, cy, pw, ph, 0xffffff, 0.001).setDepth(D + 1).setInteractive());   // swallow taps on the card
    cardHit.on('pointerdown', (p, lx, ly, e) => e && e.stopPropagation && e.stopPropagation());

    const text = (x, y, str, size, color = '#e6f7ff', weight = '700', origin = [0.5, 0.5]) => add(s.add.text(x, y, str, {
      fontFamily: FONT, fontStyle: weight, fontSize: `${size}px`, color, letterSpacing: 1,
    }).setOrigin(origin[0], origin[1]).setDepth(D + 3));

    text(cx, top + 26, 'SETTINGS', 20, '#ffffff', '800').setShadow(0, 0, css(COLORS.cyan), 12, true, true);
    const close = text(left + pw - 22, top + 24, 'X', 18, css(COLORS.magenta), '800').setInteractive({ useHandCursor: true });
    close.on('pointerdown', (p, lx, ly, e) => { if (e && e.stopPropagation) e.stopPropagation(); this.audio.uiClick(); this.close(); });

    // ── visual effects quality ──
    text(left + 20, top + 62, 'VISUAL EFFECTS', 12, css(COLORS.cyan), '800', [0, 0.5]);
    const n = QUALITY_LEVELS.length; const gap = 6;
    const bw = (pw - 40 - gap * (n - 1)) / n;
    this.qBtns = QUALITY_LEVELS.map((q, i) => {
      const bx = left + 20 + i * (bw + gap);
      const bg = add(s.add.graphics().setDepth(D + 2));
      const label = text(bx + bw / 2, top + 96, QUALITY_LABELS[q], 11, '#e6f7ff', '800');
      const zone = add(s.add.rectangle(bx + bw / 2, top + 96, bw, 36, 0xffffff, 0.001).setDepth(D + 4).setInteractive({ useHandCursor: true }));
      zone.on('pointerdown', (p, lx, ly, e) => { if (e && e.stopPropagation) e.stopPropagation(); this.audio.uiClick(); updateSettings({ quality: q }); });
      return { q, bx, bw, bg, label, y: top + 96 };
    });
    this.hint = text(cx, top + 136, '', 11, '#a99fd6', '400');
    this.hint.setWordWrapWidth(pw - 40).setAlign('center');

    // ── sliders ──
    this.sliders = {};
    const slider = (key, label, y) => {
      text(left + 20, y - 18, label, 12, css(COLORS.cyan), '800', [0, 0.5]);
      const val = text(left + pw - 20, y - 18, '', 12, '#ffffff', '800', [1, 0.5]);
      const x0 = left + 28; const x1 = left + pw - 28;
      const g = add(s.add.graphics().setDepth(D + 2));
      const zone = add(s.add.rectangle((x0 + x1) / 2, y, x1 - x0 + 30, 38, 0xffffff, 0.001).setDepth(D + 4).setInteractive({ useHandCursor: true }));
      const set = (px) => {
        const v = Math.min(1, Math.max(0, (px - x0) / (x1 - x0)));
        updateSettings({ [key]: Math.round(v * 100) / 100 });
      };
      zone.on('pointerdown', (p, lx, ly, e) => { if (e && e.stopPropagation) e.stopPropagation(); this.drag = { key, set }; set(p.x); });
      this.sliders[key] = { g, val, x0, x1, y };
    };
    slider('music', 'MUSIC', top + 196);
    slider('sfx', 'SOUND EFFECTS', top + 256);

    // ── mute + done ──
    this.muteG = add(s.add.graphics().setDepth(D + 2));
    this.muteText = text(cx, top + 312, '', 12, '#ffffff', '800');
    const muteZone = add(s.add.rectangle(cx - pw / 4, top + 312, (pw - 50) / 2, 34, 0xffffff, 0.001).setDepth(D + 4).setInteractive({ useHandCursor: true }));
    muteZone.on('pointerdown', (p, lx, ly, e) => { if (e && e.stopPropagation) e.stopPropagation(); this.audio.toggleMute(); this.audio.uiClick(); });
    this.muteBox = { x: left + 20, y: top + 295, w: (pw - 50) / 2, h: 34 };
    this.muteText.setPosition(this.muteBox.x + this.muteBox.w / 2, top + 312);

    this.doneG = add(s.add.graphics().setDepth(D + 2));
    this.doneBox = { x: left + 30 + (pw - 50) / 2, y: top + 295, w: (pw - 50) / 2, h: 34 };
    this.doneG.fillStyle(COLORS.cyan, 0.9); this.doneG.fillRoundedRect(this.doneBox.x, this.doneBox.y, this.doneBox.w, this.doneBox.h, 8);
    text(this.doneBox.x + this.doneBox.w / 2, top + 312, 'DONE', 13, '#0b0220', '800');
    const doneZone = add(s.add.rectangle(this.doneBox.x + this.doneBox.w / 2, top + 312, this.doneBox.w, 34, 0xffffff, 0.001).setDepth(D + 4).setInteractive({ useHandCursor: true }));
    doneZone.on('pointerdown', (p, lx, ly, e) => { if (e && e.stopPropagation) e.stopPropagation(); this.audio.uiClick(); this.close(); });

    text(cx, top + ph - 14, 'TIP: PRESS M TO MUTE', 10, '#7a70a8', '400');
  }

  open() {
    if (this.isOpen) return;
    this.build();
    this.isOpen = true;
    this.scene.input.on('pointermove', this.onMove);
    this.scene.input.on('pointerup', this.onUp);
    this.scene.input.on('pointerupoutside', this.onUp);
    if (this.scene.input.keyboard) this.scene.input.keyboard.on('keydown-ESC', this.onEsc);
    this.refresh();
    this.items.forEach((o) => { if (o.setAlpha) o.setAlpha(0); });
    this.scene.tweens.add({ targets: this.items, alpha: 1, duration: 140 });
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.drag = null;
    this.scene.input.off('pointermove', this.onMove);
    this.scene.input.off('pointerup', this.onUp);
    this.scene.input.off('pointerupoutside', this.onUp);
    if (this.scene.input.keyboard) this.scene.input.keyboard.off('keydown-ESC', this.onEsc);
    this.scene.tweens.killTweensOf(this.items);
    this.items.forEach((o) => o.destroy());
    this.items = [];
  }

  /** Redraw every control from the current settings. */
  refresh() {
    if (!this.isOpen) return;
    const st = getSettings();
    for (const b of this.qBtns) {
      const on = b.q === st.quality;
      b.bg.clear();
      b.bg.fillStyle(on ? COLORS.cyan : 0x1a0f3d, on ? 0.95 : 0.9);
      b.bg.fillRoundedRect(b.bx, b.y - 18, b.bw, 36, 8);
      b.bg.lineStyle(1.5, on ? 0xffffff : COLORS.violet, on ? 0.9 : 0.7);
      b.bg.strokeRoundedRect(b.bx, b.y - 18, b.bw, 36, 8);
      b.label.setColor(on ? '#0b0220' : '#e6f7ff');
    }
    this.hint.setText(HINTS[st.quality] || '');

    for (const [key, sl] of Object.entries(this.sliders)) {
      const v = st[key];
      const kx = sl.x0 + (sl.x1 - sl.x0) * v;
      sl.g.clear();
      sl.g.lineStyle(4, 0x2a1a5e, 1); sl.g.lineBetween(sl.x0, sl.y, sl.x1, sl.y);
      sl.g.lineStyle(4, COLORS.cyan, 1); sl.g.lineBetween(sl.x0, sl.y, kx, sl.y);
      sl.g.fillStyle(COLORS.cyan, 0.25); sl.g.fillCircle(kx, sl.y, 14);
      sl.g.fillStyle(0xffffff, 1); sl.g.fillCircle(kx, sl.y, 8);
      sl.val.setText(`${Math.round(v * 100)}%`);
    }

    const b = this.muteBox; const muted = st.muted;
    this.muteG.clear();
    this.muteG.fillStyle(muted ? COLORS.red : 0x1a0f3d, muted ? 0.9 : 0.9);
    this.muteG.fillRoundedRect(b.x, b.y, b.w, b.h, 8);
    this.muteG.lineStyle(1.5, muted ? COLORS.red : COLORS.violet, 0.9); this.muteG.strokeRoundedRect(b.x, b.y, b.w, b.h, 8);
    this.muteText.setText(muted ? 'SOUND: MUTED' : 'SOUND: ON');
  }

  destroy() {
    this.close();
    if (this.unsub) this.unsub();
  }
}
