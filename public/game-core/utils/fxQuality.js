/**
 * Visual-effects configuration (pure, no DOM) so the rules can be unit-tested and shared with the dashboard.
 *
 * Every effect can be switched ON/OFF and has its own level (normal / high / veryhigh / ultra).
 * A "preset" sets all effects at once; when the effects are mixed the preset reads "custom".
 */
export const QUALITY_LEVELS = Object.freeze(['off', 'normal', 'high', 'veryhigh', 'ultra']);   // presets
export const EFFECT_LEVELS = Object.freeze(['normal', 'high', 'veryhigh', 'ultra']);           // per-effect levels

export const QUALITY_LABELS = Object.freeze({
  off: 'OFF', normal: 'NORMAL', high: 'HIGH', veryhigh: 'V.HIGH', ultra: 'ULTRA', custom: 'CUSTOM',
});

export const QUALITY_SCALE = Object.freeze({
  off: 0, normal: 0.75, high: 1.3, veryhigh: 2.1, ultra: 3.2,
});

/** Every effect the player can control. */
export const EFFECTS = Object.freeze([
  { id: 'board', label: 'Board particles', desc: 'Floating neon motes and ambient sparks on the table' },
  { id: 'collision', label: 'Collision particles', desc: 'Bursts, shockwaves and bouncing sparks when things hit' },
  { id: 'wallSparks', label: 'Boundary sparks', desc: 'Electricity on the walls when the puck or a paddle hits them' },
  { id: 'sparks', label: 'Paddle & puck sparks', desc: 'Rim particles and sparks shed while moving' },
  { id: 'trails', label: 'Trails', desc: 'Motion trails behind the puck and paddles' },
  { id: 'glow', label: 'Glow & arcs', desc: 'Pulsing halos and electric arcs around the puck and paddles' },
  { id: 'shake', label: 'Screen shake', desc: 'Camera shake on hard hits and goals' },
]);

export const EFFECT_IDS = Object.freeze(EFFECTS.map((e) => e.id));

export function normalizeQuality(q) {
  return QUALITY_LEVELS.includes(q) ? q : null;
}

export function normalizeLevel(l) {
  return EFFECT_LEVELS.includes(l) ? l : null;
}

/** Sensible default: phones and "reduce motion" users start on NORMAL, everyone else on HIGH. */
export function defaultQuality({ mobile = false, reduced = false } = {}) {
  return mobile || reduced ? 'normal' : 'high';
}

/** Particle multiplier for a preset / level name ('off' = 0). */
export function scaleFor(q) {
  return QUALITY_SCALE[normalizeQuality(q) || 'high'];
}

/** The effects object for a preset ('off' turns everything off but keeps levels at 'normal'). */
export function presetEffects(preset) {
  const q = normalizeQuality(preset) || 'high';
  const out = {};
  for (const id of EFFECT_IDS) out[id] = q === 'off' ? { on: false, level: 'normal' } : { on: true, level: q };
  return out;
}

/** Validates a (possibly partial / corrupt) effects object against a base. */
export function normalizeEffects(raw, base) {
  const out = {};
  for (const id of EFFECT_IDS) {
    const r = raw && raw[id];
    const b = (base && base[id]) || { on: true, level: 'high' };
    out[id] = {
      on: r && typeof r.on === 'boolean' ? r.on : b.on,
      level: (r && normalizeLevel(r.level)) || b.level,
    };
  }
  return out;
}

/** 'off' when nothing is on, 'high' (etc.) when all effects are on at one level, otherwise 'custom'. */
export function derivePreset(effects) {
  const list = EFFECT_IDS.map((id) => effects[id]);
  if (list.every((e) => !e.on)) return 'off';
  if (list.every((e) => e.on && e.level === list[0].level)) return list[0].level;
  return 'custom';
}

/** Particle scale of one effect (0 when it is switched off). */
export function effectScale(effects, id) {
  const e = effects[id];
  return e && e.on ? scaleFor(e.level) : 0;
}

/** Hard caps so ULTRA stays playable: how many arcs one tracked object may draw per flicker. */
export function maxArcsFor(level) {
  return { off: 0, normal: 4, high: 6, veryhigh: 8, ultra: 11 }[normalizeQuality(level) || 'high'];
}

/** Maximum live collision sparks (the physics sparks) per level. */
export function maxSparksFor(level) {
  return { off: 0, normal: 50, high: 90, veryhigh: 150, ultra: 240 }[normalizeQuality(level) || 'high'];
}

/** Trail ribbon segments per level. */
export function trailSegmentsFor(level) {
  return { off: 0, normal: 10, high: 14, veryhigh: 20, ultra: 28 }[normalizeQuality(level) || 'high'];
}
