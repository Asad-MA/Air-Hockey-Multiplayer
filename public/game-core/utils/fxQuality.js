/**
 * Visual-effects quality levels (pure, no DOM) so the mapping can be unit-tested.
 * The scale multiplies particle counts, arc counts and emitter rates everywhere.
 */
export const QUALITY_LEVELS = Object.freeze(['off', 'normal', 'high', 'veryhigh', 'ultra']);

export const QUALITY_LABELS = Object.freeze({
  off: 'OFF', normal: 'NORMAL', high: 'HIGH', veryhigh: 'V.HIGH', ultra: 'ULTRA',
});

export const QUALITY_SCALE = Object.freeze({
  off: 0, normal: 0.75, high: 1.3, veryhigh: 2.1, ultra: 3.2,
});

export function normalizeQuality(q) {
  return QUALITY_LEVELS.includes(q) ? q : null;
}

/** Sensible default: phones and "reduce motion" users start on NORMAL, everyone else on HIGH. */
export function defaultQuality({ mobile = false, reduced = false } = {}) {
  return mobile || reduced ? 'normal' : 'high';
}

export function scaleFor(q) {
  return QUALITY_SCALE[normalizeQuality(q) || 'high'];
}

/** Camera shake and big flashes are reserved for HIGH and above. */
export function allowsShake(q) {
  return q === 'high' || q === 'veryhigh' || q === 'ultra';
}

/** Hard caps so ULTRA stays playable: how many arcs one tracked object may draw per flicker. */
export function maxArcsFor(q) {
  return { off: 0, normal: 6, high: 9, veryhigh: 12, ultra: 16 }[normalizeQuality(q) || 'high'];
}
