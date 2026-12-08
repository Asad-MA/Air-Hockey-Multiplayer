import { defaultQuality, normalizeQuality } from './fxQuality.js';

/**
 * Player settings shared by every scene: effects quality + music / sfx volume + mute.
 * Persisted in localStorage; `getSettings()` always returns the same live object.
 */
const KEY = 'airhockey.settings.v1';
const OLD_AUDIO_KEY = 'airhockey.audio.v1';
const listeners = new Set();
let state = null;

const clamp01 = (v, d) => (typeof v === 'number' && isFinite(v) ? Math.min(1, Math.max(0, v)) : d);

const env = () => {
  let mobile = false; let reduced = false;
  try { mobile = /Mobi|Android|iPhone/i.test(navigator.userAgent); } catch (e) { /* no navigator */ }
  try { reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { /* no matchMedia */ }
  return { mobile, reduced };
};

function load() {
  const d = { quality: defaultQuality(env()), music: 0.5, sfx: 0.9, muted: false };
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) || 'null') || JSON.parse(localStorage.getItem(OLD_AUDIO_KEY) || 'null') || {};
  } catch (e) { saved = {}; }
  return {
    quality: normalizeQuality(saved.quality) || d.quality,
    music: clamp01(saved.music, d.music),
    sfx: clamp01(saved.sfx, d.sfx),
    muted: typeof saved.muted === 'boolean' ? saved.muted : d.muted,
  };
}

export function getSettings() {
  if (!state) state = load();
  return state;
}

/** Merge a partial update, persist it and notify listeners with (settings, changedKeys). */
export function updateSettings(patch = {}) {
  const s = getSettings();
  const changed = [];
  if ('quality' in patch && normalizeQuality(patch.quality) && patch.quality !== s.quality) { s.quality = patch.quality; changed.push('quality'); }
  if ('music' in patch) { const v = clamp01(patch.music, s.music); if (v !== s.music) { s.music = v; changed.push('music'); } }
  if ('sfx' in patch) { const v = clamp01(patch.sfx, s.sfx); if (v !== s.sfx) { s.sfx = v; changed.push('sfx'); } }
  if ('muted' in patch && typeof patch.muted === 'boolean' && patch.muted !== s.muted) { s.muted = patch.muted; changed.push('muted'); }
  if (changed.length) {
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* private mode */ }
    listeners.forEach((fn) => fn(s, changed));
  }
  return s;
}

/** Returns an unsubscribe function. */
export function onSettingsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
