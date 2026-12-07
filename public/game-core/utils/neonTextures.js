/**
 * Code-generated neon textures for the paddles, puck and sparks. No image files: the colours stay in
 * sync with COLORS and every texture is crisp at any display size.
 *   neon-paddle-me   cyan  (the local player, always the bottom paddle)
 *   neon-paddle-opp  magenta
 *   neon-puck        white-hot core, cyan | magenta split rim
 *   fx-streak        a tapered spark streak (rotated along its velocity)
 */

export const canvasTexture = (scene, key, w, h, draw) => {
  if (scene.textures.exists(key)) return scene.textures.get(key);
  const tex = scene.textures.createCanvas(key, w, h);
  draw(tex.context, w, h, tex);
  tex.refresh();
  return tex;
};

const css = (hex, a = 1) => `rgba(${(hex >> 16) & 255},${(hex >> 8) & 255},${hex & 255},${a})`;

function drawPaddle(c, S, hex) {
  const cx = S / 2;
  const R = S / 2;
  // dark glassy disc, tinted towards the rim
  let g = c.createRadialGradient(cx, cx, 0, cx, cx, R);
  g.addColorStop(0, 'rgba(10,5,38,0.96)');
  g.addColorStop(0.6, 'rgba(14,7,50,0.94)');
  g.addColorStop(0.92, css(hex, 0.32));
  g.addColorStop(1, css(hex, 0.55));
  c.fillStyle = g;
  c.beginPath(); c.arc(cx, cx, R - 2, 0, Math.PI * 2); c.fill();

  // outer neon ring: coloured glow, then a white-hot core line
  const ringR = R - 13;
  for (const [blur, w] of [[26, 13], [12, 11]]) {
    c.save();
    c.shadowColor = css(hex, 1); c.shadowBlur = blur;
    c.strokeStyle = css(hex, 1); c.lineWidth = w;
    c.beginPath(); c.arc(cx, cx, ringR, 0, Math.PI * 2); c.stroke();
    c.restore();
  }
  c.strokeStyle = 'rgba(255,255,255,0.92)'; c.lineWidth = 3;
  c.beginPath(); c.arc(cx, cx, ringR, 0, Math.PI * 2); c.stroke();

  // segmented inner ring (eight arcs)
  c.save();
  c.shadowColor = css(hex, 1); c.shadowBlur = 8;
  c.strokeStyle = css(hex, 0.95); c.lineWidth = 5; c.lineCap = 'round';
  const seg = (Math.PI * 2) / 8;
  for (let i = 0; i < 8; i++) {
    c.beginPath(); c.arc(cx, cx, R * 0.66, i * seg + 0.12, i * seg + seg - 0.12); c.stroke();
  }
  c.restore();

  // fine inner ring + radial ticks
  c.strokeStyle = css(hex, 0.55); c.lineWidth = 1.5;
  c.beginPath(); c.arc(cx, cx, R * 0.46, 0, Math.PI * 2); c.stroke();
  c.strokeStyle = css(hex, 0.4);
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    c.beginPath(); c.moveTo(cx + Math.cos(a) * R * 0.46, cx + Math.sin(a) * R * 0.46); c.lineTo(cx + Math.cos(a) * R * 0.52, cx + Math.sin(a) * R * 0.52); c.stroke();
  }

  // glowing core
  g = c.createRadialGradient(cx, cx, 0, cx, cx, R * 0.34);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, css(hex, 0.95));
  g.addColorStop(1, css(hex, 0));
  c.fillStyle = g;
  c.beginPath(); c.arc(cx, cx, R * 0.34, 0, Math.PI * 2); c.fill();

  // glossy highlight, top-left
  c.strokeStyle = 'rgba(255,255,255,0.35)'; c.lineWidth = 4; c.lineCap = 'round';
  c.beginPath(); c.arc(cx, cx, R - 24, Math.PI * 1.08, Math.PI * 1.42); c.stroke();
}

function drawPuck(c, S, cyan, magenta) {
  const cx = S / 2;
  const R = S / 2;
  let g = c.createRadialGradient(cx, cx, 0, cx, cx, R);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.3, 'rgba(214,250,255,1)');
  g.addColorStop(0.62, 'rgba(60,40,140,0.95)');
  g.addColorStop(1, 'rgba(10,4,40,0.95)');
  c.fillStyle = g;
  c.beginPath(); c.arc(cx, cx, R - 2, 0, Math.PI * 2); c.fill();

  // split neon rim: cyan on one half, magenta on the other
  const ringR = R - 11;
  for (const [blur, w] of [[22, 13], [10, 11]]) {
    c.save();
    c.lineWidth = w; c.lineCap = 'butt';
    c.shadowBlur = blur;
    c.shadowColor = css(cyan); c.strokeStyle = css(cyan);
    c.beginPath(); c.arc(cx, cx, ringR, Math.PI * 0.5, Math.PI * 1.5); c.stroke();
    c.shadowColor = css(magenta); c.strokeStyle = css(magenta);
    c.beginPath(); c.arc(cx, cx, ringR, Math.PI * 1.5, Math.PI * 2.5); c.stroke();
    c.restore();
  }
  c.strokeStyle = 'rgba(255,255,255,0.9)'; c.lineWidth = 3;
  c.beginPath(); c.arc(cx, cx, ringR, 0, Math.PI * 2); c.stroke();

  // white-hot plasma core
  g = c.createRadialGradient(cx, cx, 0, cx, cx, R * 0.5);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.9)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.beginPath(); c.arc(cx, cx, R * 0.5, 0, Math.PI * 2); c.fill();
}

export function ensureNeonTextures(scene, COLORS) {
  canvasTexture(scene, 'neon-paddle-me', 256, 256, (c, w) => drawPaddle(c, w, COLORS.cyan));
  canvasTexture(scene, 'neon-paddle-opp', 256, 256, (c, w) => drawPaddle(c, w, COLORS.magenta));
  canvasTexture(scene, 'neon-puck', 128, 128, (c, w) => drawPuck(c, w, COLORS.cyan, COLORS.magenta));

  // spark streak: bright head, tapered tail (long axis = x)
  canvasTexture(scene, 'fx-streak', 64, 16, (c, w, h) => {
    c.save();
    c.translate(w / 2, h / 2); c.scale(1, h / w);
    const g = c.createRadialGradient(0, 0, 0, 0, 0, w / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.3, 'rgba(255,255,255,0.7)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.beginPath(); c.arc(0, 0, w / 2, 0, Math.PI * 2); c.fill();
    c.restore();
  });
}
