import ScoreManager from './scoreManager.js';
import TimerManager from './timerManager.js';
import { applyTextResolution } from '../utils/viewport.js';

export default class HUD {
  constructor(scene) {
    this.scene = scene;

    // Top strip behind the corner widgets. It spans the visible screen width, so it is re-fitted by layout().
    this.bg = this.scene.add.rectangle(0, 0, 10, 40, 0x000000, 0.3).setOrigin(0).setDepth(1);

    // Managers
    this.scoreManager = new ScoreManager(scene);
    this.timerManager = new TimerManager(scene);
  }

  /** Re-fit to the camera: `view` is the visible world rect, `zoom` the camera zoom. */
  layout(view, zoom) {
    this.bg.setPosition(view.x, view.y).setSize(view.w, 40 / zoom);
    applyTextResolution([this.scoreManager.container, this.timerManager.container], zoom);
  }

  update(delta) {
    this.timerManager.update(delta);
  }

  updateTime(t){
    this.timerManager.setRemaining(t);
  }

  addGoal(player) {
    this.scoreManager.addGoal(player);
  }

  setScores(you, opp) {
    this.scoreManager.setScores(you, opp);
  }

  resetHUD() {
    this.scoreManager.resetScores();
    this.timerManager.reset();
  }
}
