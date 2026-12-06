export class GameInfoOverlay {
    constructor(scene) {
      this.scene = scene;
      this.hideTimer = null;

      this.overlay = scene.add.graphics();
      this.overlay.fillStyle(0x46109f, 0.8);
      this.overlay.fillRect(this.scene.gameFrame.frameX, this.scene.gameFrame.frameY, this.scene.gameFrame.frameWidth, this.scene.gameFrame.frameHeight);
      this.overlay.setDepth(100).setVisible(false);

      this.text = scene.add.text(scene.scale.width / 2, scene.scale.height / 2, '', {
        fontSize: '32px',
        fill: '#ffffff',
        fontStyle: 'bold',
        align: 'center',
        wordWrap: { width: Math.max(240, scene.scale.width - 80) },
      }).setOrigin(0.5).setDepth(101).setVisible(false);
    }

    /**
     * Shows a message. `duration` ms -> auto-hide; `0` (or less) -> stays until hide()/show() is called again
     * (used for "paused" / "reconnecting" which end by an event, not by a timer).
     */
    show(message, duration = 1500) {
      this.cancelHideTimer();
      this.overlay.setVisible(true);
      this.text.setText(message).setVisible(true);

      if (duration > 0) {
        this.hideTimer = this.scene.time.delayedCall(duration, () => this.hide());
      }
    }

    /** Update the text of a message that is already on screen (e.g. a ticking countdown). */
    setText(message) {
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
