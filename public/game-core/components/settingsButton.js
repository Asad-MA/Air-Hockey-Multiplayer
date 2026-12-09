import { COLORS } from '../utils/fx.js';
import { getAudio } from '../audio/neonAudio.js';
import SettingsPanel from './settingsPanel.js';

/**
 * Neon gear button (top-left) that opens the settings panel: effects quality, music / sfx volume, mute.
 * Shows a red slash when muted and pulses while the browser still keeps audio locked (before the first tap).
 */
export default class SettingsButton {
  /**
   * The button is a screen-space widget: it is drawn around (0, 0) and placed with layout(), which keeps it the same
   * size and in the same screen corner whatever the camera zoom is. `x` / `y` are screen pixels from the top-left.
   */
  constructor(scene, { x = 28, y = 26, depth = 200 } = {}) {
    this.scene = scene;
    this.audio = getAudio(scene);
    this.sx = x; this.sy = y;
    this.x = 0; this.y = 0;
    this.g = scene.add.graphics().setDepth(depth);
    this.hit = scene.add.circle(0, 0, 20, 0xffffff, 0.001).setDepth(depth + 1).setInteractive({ useHandCursor: true });
    this.hit.on('pointerdown', (pointer, lx, ly, event) => {
      if (event && event.stopPropagation) event.stopPropagation();
      this.audio.resume();
      this.audio.uiClick();
      this.toggle();
    });
    scene.input.once('pointerdown', () => this.audio.resume());      // any first interaction unlocks audio
    this.off = this.audio.onChange(() => this.draw());
    this.pulseEvt = scene.time.addEvent({ delay: 120, loop: true, callback: () => { if (!this.audio.unlocked) this.draw(); } });
    this.layout({ x: 0, y: 0 }, 1);   // default: top-left of an un-zoomed screen; the Game scene re-places it on every fit
    this.draw();
  }

  /** `view` = visible world rect, `zoom` = camera zoom. */
  layout(view, zoom) {
    const k = 1 / zoom;
    const wx = view.x + this.sx * k; const wy = view.y + this.sy * k;
    this.g.setPosition(wx, wy).setScale(k);
    this.hit.setPosition(wx, wy).setScale(k);
  }

  toggle() {
    if (this.panel && this.panel.isOpen) { this.panel.close(); return; }
    if (!this.panel) this.panel = new SettingsPanel(this.scene);
    this.panel.open();
  }

  draw() {
    const g = this.g; const { x, y } = this;
    const muted = this.audio.muted;
    const locked = !this.audio.unlocked && !muted;
    const color = muted ? COLORS.red : COLORS.cyan;
    const pulse = locked ? 0.55 + Math.sin(this.scene.time.now / 220) * 0.3 : 1;
    g.clear();
    g.fillStyle(0x0b0220, 0.75); g.fillCircle(x, y, 17);
    g.lineStyle(5, color, 0.18 * pulse); g.strokeCircle(x, y, 17);
    g.lineStyle(2, color, 0.95 * pulse); g.strokeCircle(x, y, 17);
    // gear: ring + eight teeth + hub
    g.lineStyle(2.4, 0xffffff, pulse);
    g.strokeCircle(x, y, 6);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      g.lineBetween(x + Math.cos(a) * 6, y + Math.sin(a) * 6, x + Math.cos(a) * 9.5, y + Math.sin(a) * 9.5);
    }
    g.fillStyle(0xffffff, pulse); g.fillCircle(x, y, 2);
    if (muted) { g.lineStyle(2.5, COLORS.red, 1); g.lineBetween(x - 11, y - 11, x + 11, y + 11); }
  }

  destroy() {
    if (this.off) this.off();
    if (this.pulseEvt) this.pulseEvt.remove(false);
    if (this.panel) this.panel.destroy();
    this.g.destroy(); this.hit.destroy();
  }
}
