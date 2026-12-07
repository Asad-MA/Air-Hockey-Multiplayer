import { COLORS } from '../utils/fx.js';
import { getAudio } from '../audio/neonAudio.js';

/**
 * Small neon speaker button (top-left). Click / tap or press M to mute. While the browser still keeps
 * audio locked (before the first click / tap) it pulses as a hint.
 */
export default class SoundToggle {
  constructor(scene, { x = 28, y = 26, depth = 200 } = {}) {
    this.scene = scene;
    this.audio = getAudio(scene);
    this.x = x; this.y = y;
    this.g = scene.add.graphics().setDepth(depth).setScrollFactor(0);
    this.hit = scene.add.circle(x, y, 20, 0xffffff, 0.001).setDepth(depth + 1).setScrollFactor(0).setInteractive({ useHandCursor: true });
    this.hit.on('pointerdown', (pointer, lx, ly, event) => {
      if (event && event.stopPropagation) event.stopPropagation();
      this.audio.resume();
      this.audio.toggleMute();
      this.audio.uiClick();
    });
    // any first interaction unlocks audio
    scene.input.once('pointerdown', () => this.audio.resume());
    this.off = this.audio.onChange(() => this.draw());
    this.pulseEvt = scene.time.addEvent({ delay: 120, loop: true, callback: () => { if (!this.audio.unlocked) this.draw(); } });
    this.draw();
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
    g.fillStyle(0xffffff, pulse);
    g.fillRect(x - 8, y - 4, 5, 8);
    g.fillTriangle(x - 3, y - 4, x + 4, y - 9, x + 4, y + 9);
    g.fillTriangle(x - 3, y - 4, x + 4, y + 9, x - 3, y + 4);
    if (muted) {
      g.lineStyle(2.5, COLORS.red, 1); g.lineBetween(x - 11, y - 11, x + 11, y + 11);
    } else {
      g.lineStyle(2, color, pulse);
      for (const r of [7, 11]) { g.beginPath(); g.arc(x + 3, y, r, -0.7, 0.7); g.strokePath(); }
    }
  }

  destroy() {
    if (this.off) this.off();
    if (this.pulseEvt) this.pulseEvt.remove(false);
    this.g.destroy(); this.hit.destroy();
  }
}
