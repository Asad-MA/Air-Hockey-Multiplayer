import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QUALITY_LEVELS, EFFECT_LEVELS, QUALITY_SCALE, QUALITY_LABELS, EFFECTS, EFFECT_IDS, normalizeQuality, normalizeLevel, defaultQuality,
  scaleFor, presetEffects, normalizeEffects, derivePreset, effectScale, maxArcsFor, maxSparksFor, trailSegmentsFor,
} from '../public/game-core/utils/fxQuality.js';

test('five presets and four per-effect levels, ascending in particle scale', () => {
  assert.deepEqual([...QUALITY_LEVELS], ['off', 'normal', 'high', 'veryhigh', 'ultra']);
  assert.deepEqual([...EFFECT_LEVELS], ['normal', 'high', 'veryhigh', 'ultra']);
  for (let i = 1; i < QUALITY_LEVELS.length; i++) assert.ok(QUALITY_SCALE[QUALITY_LEVELS[i]] > QUALITY_SCALE[QUALITY_LEVELS[i - 1]]);
  assert.equal(QUALITY_SCALE.off, 0);
  for (const q of [...QUALITY_LEVELS, 'custom']) assert.ok(QUALITY_LABELS[q]);
});

test('every controllable effect has an id, a label and a description', () => {
  const ids = ['board', 'collision', 'wallSparks', 'sparks', 'trails', 'glow', 'shake'];
  assert.deepEqual([...EFFECT_IDS], ids);
  for (const e of EFFECTS) { assert.ok(e.label && e.desc); }
});

test('normalizers reject junk', () => {
  assert.equal(normalizeQuality('ultra'), 'ultra');
  assert.equal(normalizeQuality('max'), null);
  assert.equal(normalizeLevel('off'), null, 'off is a toggle, not a level');
  assert.equal(normalizeLevel('veryhigh'), 'veryhigh');
  assert.equal(scaleFor('bogus'), QUALITY_SCALE.high);
});

test('defaults: phones and reduced-motion start on normal, desktops on high', () => {
  assert.equal(defaultQuality({}), 'high');
  assert.equal(defaultQuality({ mobile: true }), 'normal');
  assert.equal(defaultQuality({ reduced: true }), 'normal');
});

test('presets set every effect; off switches all off', () => {
  const ultra = presetEffects('ultra');
  for (const id of EFFECT_IDS) assert.deepEqual(ultra[id], { on: true, level: 'ultra' });
  const off = presetEffects('off');
  for (const id of EFFECT_IDS) assert.equal(off[id].on, false);
  assert.equal(derivePreset(ultra), 'ultra');
  assert.equal(derivePreset(off), 'off');
});

test('mixed effects read as "custom"; one effect off with the rest high is custom too', () => {
  const e = presetEffects('high');
  e.trails = { on: false, level: 'high' };
  assert.equal(derivePreset(e), 'custom');
  const f = presetEffects('high');
  f.sparks = { on: true, level: 'normal' };
  assert.equal(derivePreset(f), 'custom');
});

test('normalizeEffects fills gaps from the base and ignores invalid values', () => {
  const base = presetEffects('high');
  const out = normalizeEffects({ trails: { on: false }, board: { level: 'ultra' }, sparks: { on: 'x', level: 'nope' }, junk: { on: true } }, base);
  assert.equal(out.trails.on, false);
  assert.equal(out.trails.level, 'high');
  assert.equal(out.board.level, 'ultra');
  assert.deepEqual(out.sparks, { on: true, level: 'high' });
  assert.equal(out.junk, undefined);
});

test('effectScale is 0 when off and follows the level when on', () => {
  const e = presetEffects('high');
  e.trails = { on: false, level: 'ultra' };
  e.sparks = { on: true, level: 'ultra' };
  assert.equal(effectScale(e, 'trails'), 0);
  assert.equal(effectScale(e, 'sparks'), QUALITY_SCALE.ultra);
  assert.equal(effectScale(e, 'board'), QUALITY_SCALE.high);
});

test('caps grow with the level', () => {
  for (const fn of [maxArcsFor, maxSparksFor, trailSegmentsFor]) {
    assert.equal(fn('off'), 0);
    let prev = 0;
    for (const q of EFFECT_LEVELS) { assert.ok(fn(q) > prev); prev = fn(q); }
  }
});
