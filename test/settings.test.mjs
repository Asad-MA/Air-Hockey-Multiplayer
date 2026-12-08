import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }, configurable: true });
globalThis.window = { matchMedia: () => ({ matches: false }) };

const fresh = (n) => import(`../public/game-core/utils/settings.js?case=${n}`);
const KEY = 'airhockey.settings.v2';

test('defaults: every effect on at HIGH on desktop, music 40%, sfx 90%, not muted', async () => {
  store.clear();
  const { getSettings, getEffect } = await fresh('defaults');
  const s = getSettings();
  assert.equal(s.preset, 'high');
  assert.equal(s.music, 0.4); assert.equal(s.sfx, 0.9); assert.equal(s.muted, false);
  for (const e of Object.values(s.effects)) assert.deepEqual(e, { on: true, level: 'high' });
  assert.equal(getEffect('trails').scale, 1.3);
});

test('a single effect can be toggled and levelled; the preset becomes custom', async () => {
  store.clear();
  const { getSettings, updateSettings, getEffect, onSettingsChange } = await fresh('effect');
  const seen = [];
  const off = onSettingsChange((s, changed) => seen.push(changed.join(',')));
  updateSettings({ effects: { trails: { on: false } } });
  assert.equal(getEffect('trails').on, false);
  assert.equal(getEffect('trails').scale, 0);
  assert.equal(getSettings().preset, 'custom');
  updateSettings({ effects: { sparks: { level: 'ultra' } } });
  assert.equal(getEffect('sparks').level, 'ultra');
  assert.equal(getEffect('board').level, 'high', 'other effects are untouched');
  updateSettings({ effects: { sparks: { level: 'ultra' } } });          // no change -> no event
  assert.deepEqual(seen, ['effects', 'effects']);
  off();
});

test('presets overwrite every effect; setting them back reads as the preset', async () => {
  store.clear();
  const { getSettings, updateSettings } = await fresh('preset');
  updateSettings({ effects: { trails: { on: false } } });
  updateSettings({ preset: 'ultra' });
  assert.equal(getSettings().preset, 'ultra');
  assert.ok(Object.values(getSettings().effects).every((e) => e.on && e.level === 'ultra'));
  updateSettings({ preset: 'off' });
  assert.ok(Object.values(getSettings().effects).every((e) => !e.on));
  assert.equal(getSettings().preset, 'off');
});

test('volumes are clamped, junk is ignored, everything persists', async () => {
  store.clear();
  const { getSettings, updateSettings } = await fresh('volumes');
  updateSettings({ music: 2, sfx: -1, muted: true, effects: { board: { level: 'bogus', on: 'maybe' } } });
  assert.equal(getSettings().music, 1);
  assert.equal(getSettings().sfx, 0);
  assert.equal(getSettings().muted, true);
  assert.deepEqual(getSettings().effects.board, { on: true, level: 'high' });
  const saved = JSON.parse(store.get(KEY));
  assert.equal(saved.music, 1);
  assert.equal(saved.muted, true);
});

test('saved settings load back; corrupt storage falls back to defaults', async () => {
  store.clear();
  const effects = {};
  for (const id of ['board', 'collision', 'wallSparks', 'sparks', 'trails', 'glow', 'shake']) effects[id] = { on: true, level: 'veryhigh' };
  effects.shake = { on: false, level: 'normal' };
  store.set(KEY, JSON.stringify({ effects, music: 0.2, sfx: 0.3, muted: true }));
  let { getSettings } = await fresh('load');
  assert.equal(getSettings().effects.board.level, 'veryhigh');
  assert.equal(getSettings().effects.shake.on, false);
  assert.equal(getSettings().preset, 'custom');
  assert.equal(getSettings().music, 0.2);
  store.set(KEY, '{not json');
  ({ getSettings } = await fresh('corrupt'));
  assert.equal(getSettings().preset, 'high');
});

test('settings saved by the previous versions are migrated', async () => {
  store.clear();
  store.set('airhockey.settings.v1', JSON.stringify({ quality: 'ultra', music: 0.1, sfx: 0.7, muted: true }));
  const { getSettings } = await fresh('migrate1');
  assert.equal(getSettings().preset, 'ultra');
  assert.ok(Object.values(getSettings().effects).every((e) => e.on && e.level === 'ultra'));
  assert.equal(getSettings().music, 0.1);
  assert.equal(getSettings().muted, true);
  store.clear();
  store.set('airhockey.audio.v1', JSON.stringify({ music: 0.3, sfx: 0.4, muted: false }));
  const m = await fresh('migrate0');
  assert.equal(m.getSettings().sfx, 0.4);
  assert.equal(m.getSettings().preset, 'high');
});
