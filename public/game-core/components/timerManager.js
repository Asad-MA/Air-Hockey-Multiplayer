import { COLORS } from '../utils/fx.js';

const FONT = 'Tomorrow, Roboto, sans-serif';
const css = (hex) => `#${hex.toString(16).padStart(6, '0')}`;

/** Match clock on the left of the table; turns red and pulses in the last 30 seconds. */
export default class TimerManager {
  constructor(scene) {
    this.scene = scene;
    this.timeLeft = 600; // seconds
    this.isRunning = true;
    this.warning = false;
    this.createHUD();
  }

  createHUD() {
    const f = this.scene.gameFrame;

    this.timerText = this.scene.add.text(0, 0, this.formatTime(this.timeLeft), {
      fontFamily: FONT, fontStyle: '800', fontSize: '30px', color: '#e6f7ff', align: 'center',
    }).setOrigin(0.5).setShadow(0, 0, css(COLORS.cyan), 12, true, true);

    // table space (not screen space): it stays on the table's left edge whatever the screen shape is
    this.container = this.scene.add.container(f.frameX + 40, f.frameY + f.frameHeight / 2, [this.timerText]);
    this.container.setDepth(2).setRotation(Phaser.Math.DegToRad(-90));
  }

  /** `delta` is the remaining time in ms, as sent by the server. */
  update(delta) {
    if (!this.isRunning) return;

    this.timeLeft = delta / 1000;
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      this.isRunning = false;
      this.onTimeUp();
    }
    this.timerText.setText(this.formatTime(this.timeLeft));
    this.setWarning(this.timeLeft > 0 && this.timeLeft <= 30);
  }

  setWarning(on) {
    if (on === this.warning) return;
    this.warning = on;
    const color = on ? COLORS.red : COLORS.cyan;
    this.timerText.setColor(on ? '#ff8a96' : '#e6f7ff').setShadow(0, 0, css(color), 14, true, true);
    if (this.pulse) { this.pulse.remove(); this.pulse = null; this.timerText.setScale(1); }
    if (on) this.pulse = this.scene.tweens.add({ targets: this.timerText, scale: 1.18, duration: 420, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
  }

  formatTime(seconds) {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  }

  onTimeUp() {
    this.timerText.setText('0:00');
  }

  reset(timeInSeconds = 60) {
    this.timeLeft = timeInSeconds;
    this.isRunning = true;
    this.timerText.setText(this.formatTime(this.timeLeft));
  }

  pause() { this.isRunning = false; }

  resume() { this.isRunning = true; }
}
