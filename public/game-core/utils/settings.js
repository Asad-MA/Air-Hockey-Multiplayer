import {
  defaultQuality, normalizeQuality, normalizeEffects, presetEffects, derivePreset, effectScale, EFFECT_IDS,
} from './fxQuality.js';

/**
 * Player settings shared by every page (the game scenes AND the dashboard): per-effect on/off + level,
 * music / sfx volume and mute. Persisted in localStorage; `getSettings()` always returns the same live object.
 *
 *   { preset, effects: { board:{on,level}, collision:{...}, ... }, music, sfx, muted }
 */
const KEY = 'airhockey.settings.v2';
const OLD_KEYS = ['airhockey.settings.v1', 'airhockey.audio.v1'];
const listeners = new Set();
let state = null;

/** Defaults for the audio part (music sits well under the effects by default). */
export const DEFAULT_AUDIO = Object.freeze({ music: 0.4, sfx: 0.9, muted: false });

const clamp01 = (v, d) => (typeof v === 'number' && isFinite(v) ? Math.min(1, Math.max(0, v)) : d);

const env = () => {
  let mobile = false; let reduced = false;
  try { mobile = /Mobi|Android|iPhone/i.test(navigator.userAgent); } catch (e) { /* no navigator */ }
  try { reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { /* no matchMedia */ }
  return { mobile, reduced };
};

const readJSON = (key) => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; } };

function load() {
  const defPreset = defaultQuality(env());
  const d = { ...DEFAULT_AUDIO, effects: presetEffects(defPreset) };
  const v2 = readJSON(KEY);
  const old = !v2 && (readJSON(OLD_KEYS[0]) || readJSON(OLD_KEYS[1]));
  const saved = v2 || old || {};
  // v1 stored a single `quality` preset: expand it to all effects
  const base = !v2 && old && normalizeQuality(old.quality) ? presetEffects(old.quality) : d.effects;
  const effects = normalizeEffects(saved.effects, base);
  return {
    preset: derivePreset(effects),
    effects,
    music: clamp01(saved.music, d.music),
    sfx: clamp01(saved.sfx, d.sfx),
    muted: typeof saved.muted === 'boolean' ? saved.muted : d.muted,
  };
}

export function getSettings() {
  if (!state) state = load();
  return state;
}

/** State of one effect: { on, level, scale } (scale is 0 when it is off). */
export function getEffect(id) {
  const s = getSettings();
  const e = s.effects[id] || { on: false, level: 'normal' };
  return { on: e.on, level: e.level, scale: effectScale(s.effects, id) };
}

/**
 * Merge a partial update, persist it and notify listeners with (settings, changedKeys).
 * patch: { preset?, effects?: { [id]: { on?, level? } }, music?, sfx?, muted? }
 * changed keys: 'effects' (any effect or preset changed), 'music', 'sfx', 'muted'
 */
export function updateSettings(patch = {}) {
  const s = getSettings();
  const changed = [];
  const before = JSON.stringify(s.effects);

  if ('preset' in patch && normalizeQuality(patch.preset)) s.effects = presetEffects(patch.preset);
  if (patch.effects) {
    const merged = {};
    for (const id of EFFECT_IDS) merged[id] = { ...s.effects[id], ...(patch.effects[id] || {}) };
    s.effects = normalizeEffects(merged, s.effects);
  }
  if (JSON.stringify(s.effects) !== before) { s.preset = derivePreset(s.effects); changed.push('effects'); }

  if ('music' in patch) { const v = clamp01(patch.music, s.music); if (v !== s.music) { s.music = v; changed.push('music'); } }
  if ('sfx' in patch) { const v = clamp01(patch.sfx, s.sfx); if (v !== s.sfx) { s.sfx = v; changed.push('sfx'); } }
  if ('muted' in patch && typeof patch.muted === 'boolean' && patch.muted !== s.muted) { s.muted = patch.muted; changed.push('muted'); }

  if (changed.length) {
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* private mode */ }
    listeners.forEach((fn) => fn(s, changed));
  }
  return s;
}

/** Returns an unsubscribe function. Also fires when another tab (e.g. the dashboard) changes the settings. */
export function onSettingsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Settings changed in another tab / page (the dashboard) apply to a running game immediately.
try {
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY || !e.newValue) return;
    const fresh = JSON.parse(e.newValue);
    const s = getSettings();
    const changed = [];
    const effects = normalizeEffects(fresh.effects, s.effects);
    if (JSON.stringify(effects) !== JSON.stringify(s.effects)) { s.effects = effects; s.preset = derivePreset(effects); changed.push('effects'); }
    for (const k of ['music', 'sfx']) { const v = clamp01(fresh[k], s[k]); if (v !== s[k]) { s[k] = v; changed.push(k); } }
    if (typeof fresh.muted === 'boolean' && fresh.muted !== s.muted) { s.muted = fresh.muted; changed.push('muted'); }
    if (changed.length) listeners.forEach((fn) => fn(s, changed));
  });
} catch (err) { /* not in a browser */ }
