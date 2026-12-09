import { COLORS } from '../utils/fx.js';
import { getAudio } from '../audio/neonAudio.js';
import { getSettings, updateSettings, onSettingsChange } from '../utils/settings.js';
import { applyTextResolution } from '../utils/viewport.js';
import { QUALITY_LEVELS, QUALITY_LABELS, EFFECTS, EFFECT_LEVELS } from '../utils/fxQuality.js';

const FONT = 'Tomorrow, Roboto, sans-serif';
const css = (hex) => `#${hex.toString(16).padStart(6, '0')}`;
const LEVEL_SHORT = { normal: 'NORMAL', high: 'HIGH', veryhigh: 'V.HIGH', ultra: 'ULTRA' };

/**
 * Modal settings card with two tabs:
 *   EFFECTS : preset (OFF / NORMAL / HIGH / V.HIGH / ULTRA) + every effect with its own ON/OFF switch and level
 *   AUDIO   : music volume, sound-effects volume, mute
 * Changes apply live and are saved (the dashboard edits the very same settings). The match keeps running behind it.
 * The whole card is one container that scales down to fit short screens.
 */
export default class SettingsPanel {
  constructor(scene) {
    this.scene = scene;
    this.audio = getAudio(scene);
    this.isOpen = false;
    this.tab = 'effects';
    this.drag = null;
    this.unsub = onSettingsChange(() => this.refresh());
    this.onMove = (p) => { if (this.drag) this.drag.set(p.x); };
    this.onUp = () => {
      if (!this.drag) return;
      if (this.drag.key === 'sfx') this.audio.hitPaddle(520);
      this.drag = null;
    };
    this.onEsc = () => { if (this.isOpen) this.close(); };
  }

  build() {
    const s = this.scene;
    const z = s.cameras.main.zoom || 1;
    const W = s.scale.width / z; const H = s.scale.height / z;
    const pw = 360; const ph = 486;
    // The card is a screen-space widget: sized in screen pixels, so it looks the same under any camera zoom.
    const fit = Math.min(1, (s.scale.width - 12) / pw, (s.scale.height - 12) / ph) / z;
    const D = 300;
    this.items = [];                       // everything that is not in the container (backdrop)

    this.blocker = s.add.rectangle(s.scale.width / 2, s.scale.height / 2, W * 2, H * 2, 0x05010f, 0.72).setScrollFactor(0).setDepth(D).setInteractive();
    this.blocker.on('pointerdown', () => this.close());
    this.items.push(this.blocker);

    const root = s.add.container(s.scale.width / 2, s.scale.height / 2).setScrollFactor(0).setDepth(D + 1).setScale(fit);
    this.root = root;
    this.items.push(root);
    const add = (o) => { root.add(o); return o; };
    const L = -pw / 2; const T = -ph / 2;

    const card = add(s.add.graphics());
    card.fillStyle(COLORS.ink, 0.97); card.fillRoundedRect(L, T, pw, ph, 14);
    card.lineStyle(6, COLORS.cyan, 0.18); card.strokeRoundedRect(L, T, pw, ph, 14);
    card.lineStyle(2, COLORS.cyan, 0.95); card.strokeRoundedRect(L, T, pw, ph, 14);
    const swallow = add(s.add.rectangle(0, 0, pw, ph, 0xffffff, 0.001).setInteractive());
    swallow.on('pointerdown', (p, lx, ly, e) => e && e.stopPropagation && e.stopPropagation());

    const text = (x, y, str, size, color = '#e6f7ff', weight = '700', origin = [0.5, 0.5]) => add(s.add.text(x, y, str, {
      fontFamily: FONT, fontStyle: weight, fontSize: `${size}px`, color, letterSpacing: 1,
    }).setOrigin(origin[0], origin[1]));
    const button = (x, y, w, h, onTap) => {
      const gfx = add(s.add.graphics());
      const label = text(x + w / 2, y + h / 2, '', 10, '#e6f7ff', '800');
      const zone = add(s.add.rectangle(x + w / 2, y + h / 2, w, h, 0xffffff, 0.001).setInteractive({ useHandCursor: true }));
      zone.on('pointerdown', (p, lx, ly, e) => { if (e && e.stopPropagation) e.stopPropagation(); this.audio.uiClick(); onTap(); });
      return { gfx, label, x, y, w, h, zone };
    };

    text(0, T + 26, 'SETTINGS', 20, '#ffffff', '800').setShadow(0, 0, css(COLORS.cyan), 12, true, true);
    const close = text(L + pw - 22, T + 24, 'X', 18, css(COLORS.magenta), '800').setInteractive({ useHandCursor: true });
    close.on('pointerdown', (p, lx, ly, e) => { if (e && e.stopPropagation) e.stopPropagation(); this.audio.uiClick(); this.close(); });

    // tabs
    const tw = (pw - 44) / 2;
    this.tabs = {
      effects: button(L + 18, T + 52, tw, 30, () => this.setTab('effects')),
      audio: button(L + 26 + tw, T + 52, tw, 30, () => this.setTab('audio')),
    };
    this.tabs.effects.label.setText('EFFECTS'); this.tabs.audio.label.setText('AUDIO');

    // ── EFFECTS tab ──
    this.fxGroup = [];
    const fx = (o) => { this.fxGroup.push(o); return o; };
    fx(text(L + 18, T + 104, 'PRESET', 11, css(COLORS.cyan), '800', [0, 0.5]));
    this.presetLabel = fx(text(L + pw - 18, T + 104, '', 10, '#a99fd6', '700', [1, 0.5]));
    const n = QUALITY_LEVELS.length; const gap = 5; const pbw = (pw - 36 - gap * (n - 1)) / n;
    this.presetBtns = QUALITY_LEVELS.map((q, i) => {
      const b = button(L + 18 + i * (pbw + gap), T + 118, pbw, 28, () => updateSettings({ preset: q }));
      b.q = q; b.label.setText(QUALITY_LABELS[q]); b.label.setFontSize(9);
      this.fxGroup.push(b.gfx, b.label, b.zone);
      return b;
    });

    this.rows = EFFECTS.map((e, i) => {
      const y = T + 164 + i * 38;
      const name = fx(text(L + 18, y + 14, e.label.toUpperCase(), 9, '#e6f7ff', '800', [0, 0.5]));
      name.setWordWrapWidth(104);
      const toggle = button(L + 124, y + 2, 42, 24, () => updateSettings({ effects: { [e.id]: { on: !getSettings().effects[e.id].on } } }));
      this.fxGroup.push(toggle.gfx, toggle.label, toggle.zone);
      const lw = 38; const lg = 3;
      const levels = EFFECT_LEVELS.map((lvl, k) => {
        const b = button(L + 174 + k * (lw + lg), y + 2, lw, 24, () => updateSettings({ effects: { [e.id]: { on: true, level: lvl } } }));
        b.lvl = lvl; b.label.setText(LEVEL_SHORT[lvl]); b.label.setFontSize(8);
        this.fxGroup.push(b.gfx, b.label, b.zone);
        return b;
      });
      return { id: e.id, name, toggle, levels };
    });

    // ── AUDIO tab ──
    this.audioGroup = [];
    const au = (o) => { this.audioGroup.push(o); return o; };
    this.sliders = {};
    const slider = (key, label, y) => {
      au(text(L + 24, y - 20, label, 12, css(COLORS.cyan), '800', [0, 0.5]));
      const val = au(text(L + pw - 24, y - 20, '', 12, '#ffffff', '800', [1, 0.5]));
      const x0 = L + 34; const x1 = L + pw - 34;
      const g = au(add(s.add.graphics()));
      const zone = au(add(s.add.rectangle((x0 + x1) / 2, y, x1 - x0 + 34, 40, 0xffffff, 0.001).setInteractive({ useHandCursor: true })));
      const set = (px) => {
        const lx = (px - root.x) / (root.scaleX * (this.scene.cameras.main.zoom || 1));   // pointer -> card space
        const v = Math.min(1, Math.max(0, (lx - x0) / (x1 - x0)));
        updateSettings({ [key]: Math.round(v * 100) / 100 });
      };
      zone.on('pointerdown', (p, lx, ly, e) => { if (e && e.stopPropagation) e.stopPropagation(); this.drag = { key, set }; set(p.x); });
      this.sliders[key] = { g, val, x0, x1, y };
    };
    slider('music', 'MUSIC', T + 150);
    slider('sfx', 'SOUND EFFECTS', T + 226);
    this.muteBtn = button(L + 24, T + 270, pw - 48, 34, () => this.audio.toggleMute());
    this.audioGroup.push(this.muteBtn.gfx, this.muteBtn.label, this.muteBtn.zone);
    au(text(0, T + 340, 'The soundtrack speeds up and adds guitars\nas the match heats up.', 10, '#7a70a8', '400')).setAlign('center');

    // ── footer ──
    const done = button(L + pw / 2 - 70, T + ph - 62, 140, 34, () => this.close());
    done.gfx.fillStyle(COLORS.cyan, 0.95); done.gfx.fillRoundedRect(done.x, done.y, done.w, done.h, 8);
    done.label.setText('DONE').setColor('#0b0220').setFontSize(13);
    text(0, T + ph - 16, 'TIP: PRESS M TO MUTE  -  ESC TO CLOSE', 9, '#7a70a8', '400');
    applyTextResolution(root, 1);   // screen-sized card: crisp at the device pixel ratio
  }

  setTab(tab) { this.tab = tab; this.refresh(); }

  /** The screen changed shape while the card is open: rebuild it for the new size (no fade, keeps the tab). */
  relayout() {
    if (!this.isOpen) return;
    this.drag = null;
    this.items.forEach((o) => o.destroy());
    this.items = [];
    this.build();
    this.refresh();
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
    this.root.setAlpha(0);
    this.scene.tweens.add({ targets: this.root, alpha: 1, duration: 140 });
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.drag = null;
    this.scene.input.off('pointermove', this.onMove);
    this.scene.input.off('pointerup', this.onUp);
    this.scene.input.off('pointerupoutside', this.onUp);
    if (this.scene.input.keyboard) this.scene.input.keyboard.off('keydown-ESC', this.onEsc);
    this.scene.tweens.killTweensOf(this.root);
    this.items.forEach((o) => o.destroy());
    this.items = [];
  }

  /** Style a button: filled (selected), outlined (idle) or dimmed (disabled). */
  paint(b, { on = false, dim = false, color = COLORS.cyan, label } = {}) {
    b.gfx.clear();
    b.gfx.fillStyle(on ? color : 0x1a0f3d, on ? 0.95 : 0.9);
    b.gfx.fillRoundedRect(b.x, b.y, b.w, b.h, 7);
    b.gfx.lineStyle(1.5, on ? 0xffffff : COLORS.violet, on ? 0.9 : 0.7);
    b.gfx.strokeRoundedRect(b.x, b.y, b.w, b.h, 7);
    b.label.setColor(on ? '#0b0220' : '#e6f7ff');
    b.gfx.setAlpha(dim ? 0.4 : 1); b.label.setAlpha(dim ? 0.45 : 1);
    if (label) b.label.setText(label);
  }

  /** Redraw every control from the current settings. */
  refresh() {
    if (!this.isOpen) return;
    const st = getSettings();
    const showFx = this.tab === 'effects';
    this.fxGroup.forEach((o) => o.setVisible(showFx));
    this.audioGroup.forEach((o) => o.setVisible(!showFx));
    this.paint(this.tabs.effects, { on: showFx }); this.paint(this.tabs.audio, { on: !showFx });
    // zones must not catch taps while hidden
    for (const o of this.fxGroup) if (o.input) o.input.enabled = showFx;
    for (const o of this.audioGroup) if (o.input) o.input.enabled = !showFx;

    if (showFx) {
      for (const b of this.presetBtns) this.paint(b, { on: b.q === st.preset });
      this.presetLabel.setText(st.preset === 'custom' ? 'CUSTOM MIX' : '');
      for (const row of this.rows) {
        const e = st.effects[row.id];
        this.paint(row.toggle, { on: e.on, color: COLORS.lime, label: e.on ? 'ON' : 'OFF' });
        row.name.setAlpha(e.on ? 1 : 0.55);
        for (const b of row.levels) this.paint(b, { on: e.on && b.lvl === e.level, dim: !e.on });
      }
    } else {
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
      this.paint(this.muteBtn, { on: st.muted, color: COLORS.red, label: st.muted ? 'SOUND: MUTED' : 'SOUND: ON' });
      this.muteBtn.label.setFontSize(12);
    }
  }

  destroy() {
    this.close();
    if (this.unsub) this.unsub();
  }
}
