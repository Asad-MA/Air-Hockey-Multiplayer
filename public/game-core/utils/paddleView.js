import { TABLE } from '../physics/airHockeyPhysics.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Where my paddle is DRAWN (table units).
 *
 * The pointer is the source of truth, so the paddle follows the hand with no lag: input is read every frame (not every
 * simulation tick) and there is no interpolation delay. The collisions themselves still use the simulated paddle, which
 * is at most one tick behind. Two guards keep the picture consistent with that simulation:
 *
 *  - it never runs further ahead of the simulated paddle than the server lets a paddle travel in `leadTicks` ticks;
 *  - it never overlaps the puck: when the pointer is "inside" the puck the mallet stops at the puck's edge, exactly like
 *    the simulated paddle does (drawing at the pointer used to look wrong on very fast flicks because of this).
 *
 * @param {{x:number,y:number}} target    pointer target, already clamped to my half of the table
 * @param {{x:number,y:number}} simMe     simulated position of my paddle
 * @param {{x:number,y:number}} puck      puck position as drawn
 * @param {{minX:number,maxX:number,minY:number,maxY:number}} bounds   where my paddle may be
 * @param {{maxSpeed:number, step:number, leadTicks?:number}} opts
 */
export function drawnPaddle(target, simMe, puck, bounds, { maxSpeed, step, leadTicks = 1.5 }) {
  let x = target.x;
  let y = target.y;

  const lead = maxSpeed * step * leadTicks;
  let dx = x - simMe.x; let dy = y - simMe.y;
  const l = Math.hypot(dx, dy);
  if (l > lead) { x = simMe.x + (dx * lead) / l; y = simMe.y + (dy * lead) / l; }

  const minD = TABLE.PUCK_R + TABLE.PADDLE_R;
  dx = x - puck.x; dy = y - puck.y;
  const d = Math.hypot(dx, dy);
  if (d < minD) {
    if (d > 1e-6) { x = puck.x + (dx / d) * minD; y = puck.y + (dy / d) * minD; }
    else { x = puck.x; y = puck.y + minD; }                 // exactly on top of the puck: leave towards my own goal
    x = clamp(x, bounds.minX, bounds.maxX); y = clamp(y, bounds.minY, bounds.maxY);
  }
  return { x, y };
}
