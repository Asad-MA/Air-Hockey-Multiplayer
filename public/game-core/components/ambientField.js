import { COLORS, ensureFxTextures } from '../utils/fx.js';
import { getEffect } from '../utils/settings.js';

/**
 * Slow-drifting neon motes over the whole table: the "particle heavy" backdrop that makes the
 * arena feel charged even when the puck is quiet. Purely decorative; count follows fxScale().
 */
export default class AmbientField {
  constructor(scene) {
    ensureFxTextures(scene);
    const f = scene.gameFrame;
    const k = Math.max(0.3, getEffect('board').scale);
    const pulse = (max) => ({ onUpdate: (p, key, t) => Math.sin(Math.PI * t) * max });
    this.motes = scene.add.particles(0, 0, 'fx-dot', {
      x: { min: f.frameX + 14, max: f.frameX + f.frameWidth - 14 },
      y: { min: f.frameY + 30, max: f.frameY + f.frameHeight - 30 },
      lifespan: { min: 2600, max: 5200 },
      speedX: { min: -12, max: 12 },
      speedY: { min: -22, max: 8 },
      scale: { min: 0.06, max: 0.2 },
      alpha: pulse(0.7),
      tint: [COLORS.cyan, COLORS.magenta, COLORS.violet, COLORS.electric],
      blendMode: 'ADD',
      frequency: Math.round(55 / k),
    }).setDepth(0);
  }

  destroy() { this.motes.destroy(); }
}
