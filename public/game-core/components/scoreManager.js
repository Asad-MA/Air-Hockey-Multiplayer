import { COLORS } from '../utils/fx.js';

const FONT = 'Tomorrow, Roboto, sans-serif';
const css = (hex) => `#${hex.toString(16).padStart(6, '0')}`;

/**
 * Score read-out on the right of the table, rotated like the table itself:
 * my score (cyan) at the bottom, the opponent's (magenta) at the top.
 */
export default class ScoreManager {
  constructor(scene) {
    this.scene = scene;
    this.scores = { player1: 0, player2: 0 };   // player1 = me, player2 = opponent
    this.createHUD();
  }

  createHUD() {
    const f = this.scene.gameFrame;
    const style = (color) => ({ fontFamily: FONT, fontStyle: '800', fontSize: '34px', color: css(color), align: 'center' });

    this.youText = this.scene.add.text(-44, 0, '0', style(COLORS.cyan)).setOrigin(0.5).setShadow(0, 0, css(COLORS.cyan), 14, true, true);
    this.colon = this.scene.add.text(0, -2, ':', { ...style(COLORS.white), fontSize: '28px' }).setOrigin(0.5).setAlpha(0.7);
    this.oppText = this.scene.add.text(44, 0, '0', style(COLORS.magenta)).setOrigin(0.5).setShadow(0, 0, css(COLORS.magenta), 14, true, true);

    // table space (not screen space): it stays on the table's right edge whatever the screen shape is
    this.container = this.scene.add.container(f.frameX + f.frameWidth - 60, f.frameY + f.frameHeight / 2, [this.youText, this.colon, this.oppText]);
    this.container.setDepth(2).setRotation(Phaser.Math.DegToRad(-90));
  }

  addGoal(player) {
    if (this.scores[player] !== undefined) {
      this.scores[player]++;
      this.updateScoreDisplay();
    }
  }

  /** Authoritative scores from the server (you = player1, opponent = player2). */
  setScores(you, opp) {
    const changed = [you !== this.scores.player1 ? this.youText : null, opp !== this.scores.player2 ? this.oppText : null];
    this.scores.player1 = you;
    this.scores.player2 = opp;
    this.updateScoreDisplay();
    for (const t of changed) if (t) this.punch(t);
  }

  /** Number pops when it changes. */
  punch(text) {
    this.scene.tweens.add({ targets: text, scale: { from: 1.7, to: 1 }, duration: 380, ease: 'Back.easeOut' });
  }

  updateScoreDisplay() {
    this.youText.setText(String(this.scores.player1));
    this.oppText.setText(String(this.scores.player2));
  }

  resetScores() {
    this.scores.player1 = 0;
    this.scores.player2 = 0;
    this.updateScoreDisplay();
  }
}
