import { COLORS } from './fx.js';

const FONT = 'Tomorrow, Roboto, sans-serif';
const css = (hex) => `#${hex.toString(16).padStart(6, '0')}`;

/**
 * Centre-of-table message ("3", "Go!", "Goal!", "Reconnecting..."): same ink-and-neon look as the lobby.
 * Short words / numbers are shown big and pop in; longer messages are a calm wrapped paragraph.
 */
export class GameInfoOverlay {
    constructor(scene) {
      this.scene = scene;
      this.hideTimer = null;
      const f = scene.gameFrame;

      this.overlay = scene.add.graphics();
      this.overlay.fillStyle(0x0b0220, 0.72);
      this.overlay.fillRect(f.frameX, f.frameY, f.frameWidth, f.frameHeight);
      this.overlay.lineStyle(2, COLORS.cyan, 0.5);
      this.overlay.strokeRect(f.frameX + 1, f.frameY + 1, f.frameWidth - 2, f.frameHeight - 2);
      this.overlay.setDepth(100).setVisible(false);

      this.text = scene.add.text(f.frameX + f.frameWidth / 2, f.frameY + f.frameHeight / 2, '', {
        fontFamily: FONT,
        fontStyle: '800',
        fontSize: '32px',
        color: '#ffffff',
        align: 'center',
        letterSpacing: 2,
        wordWrap: { width: f.frameWidth - 80 },
        resolution: scene.textRes ? scene.textRes() : 1,
      }).setOrigin(0.5).setDepth(101).setVisible(false);
    }

    /**
     * Shows a message. `duration` ms -> auto-hide; `0` (or less) -> stays until hide()/show() is called again
     * (used for "paused" / "reconnecting" which end by an event, not by a timer).
     */
    show(message, duration = 1500) {
      this.cancelHideTimer();
      this.overlay.setVisible(true);
      this.setText(message);
      this.text.setVisible(true);

      const short = String(message).length <= 6;
      if (short) {
        this.scene.tweens.killTweensOf(this.text);
        this.text.setScale(1.6).setAlpha(0);
        this.scene.tweens.add({ targets: this.text, scale: 1, alpha: 1, duration: 260, ease: 'Back.easeOut' });
      } else {
        this.text.setScale(1).setAlpha(1);
      }

      if (duration > 0) {
        this.hideTimer = this.scene.time.delayedCall(duration, () => this.hide());
      }
    }

    /** Update the text of a message that is already on screen (e.g. a ticking countdown). */
    setText(message) {
      const short = String(message).length <= 6;
      const glow = /goal/i.test(message) ? COLORS.cyan : /go!/i.test(message) ? COLORS.lime : /lost|could not|cancel/i.test(message) ? COLORS.red : COLORS.magenta;
      this.text.setFontSize(short ? '96px' : '24px');
      this.text.setShadow(0, 0, css(glow), short ? 24 : 12, true, true);
      this.text.setText(message);
    }

    hide() {
      this.cancelHideTimer();
      this.overlay.setVisible(false);
      this.text.setVisible(false);
    }

    cancelHideTimer() {
      if (this.hideTimer) {
        this.hideTimer.remove(false);
        this.hideTimer = null;
      }
    }
  }
