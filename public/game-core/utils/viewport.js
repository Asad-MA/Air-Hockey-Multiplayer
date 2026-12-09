/**
 * Viewport helpers shared by the scenes.
 *
 * The match is authored in fixed "table units" (the same units the server simulates in, TABLE.W x TABLE.H).
 * The Game scene never lays anything out in screen pixels: it draws in table units and lets ONE camera zoom
 * map the table onto whatever screen it is on, so textures, walls, goals, particles, trails and text keep
 * exactly the same proportions on a phone, a tablet and a 4K monitor.
 */

/** Largest zoom at which the whole table fits the screen (letterboxed on the longer axis). */
export function fitZoom(screenW, screenH, tableW, tableH) {
  const z = Math.min(screenW / tableW, screenH / tableH);
  return Number.isFinite(z) && z > 0 ? z : 1;
}

/**
 * Text is rasterised once at a fixed resolution, so when the camera zooms in it would turn soft.
 * Rendering text at zoom x devicePixelRatio keeps it crisp (capped so a huge screen cannot allocate huge canvases).
 */
export function textResolution(zoom) {
  const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
  return Math.min(4, Math.max(1, Math.ceil(zoom * dpr)));
}

/** The part of the world the camera can see, in world units. */
export function visibleRect(cam, centerX, centerY) {
  const w = cam.width / cam.zoom;
  const h = cam.height / cam.zoom;
  return { x: centerX - w / 2, y: centerY - h / 2, w, h };
}

/** Re-rasterise every Text in `objects` (containers are searched recursively) at the resolution for `zoom`. */
export function applyTextResolution(objects, zoom) {
  const res = textResolution(zoom);
  const visit = (o) => {
    if (!o) return;
    if (o.type === 'Text' && o.style && o.style.resolution !== res) o.setResolution(res);
    if (o.list) o.list.forEach(visit);
  };
  (Array.isArray(objects) ? objects : [objects]).forEach(visit);
}

/**
 * Size factor for screen-space UI (loading screen, lobby cards...): 1 on a ~520x760 viewport, shrinking on small
 * phones and growing a little on big screens. Unlike devicePixelRatio it follows the viewport, not the pixel density,
 * so a 3x phone no longer gets a 3x oversized UI.
 */
export function uiScale(screenW, screenH) {
  const k = Math.min(screenW / 520, screenH / 760);
  return Math.min(1.25, Math.max(0.55, Number.isFinite(k) ? k : 1));
}
