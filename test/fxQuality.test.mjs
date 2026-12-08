import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QUALITY_LEVELS, QUALITY_SCALE, QUALITY_LABELS, normalizeQuality, defaultQuality, scaleFor, allowsShake, maxArcsFor,
} from '../public/game-core/utils/fxQuality.js';

test('five levels in ascending order of particle scale', () => {
  assert.deepEqual([...QUALITY_LEVELS], ['off', 'normal', 'high', 'veryhigh', 'ultra']);
  for (let i = 1; i < QUALITY_LEVELS.length; i++) {
    assert.ok(QUALITY_SCALE[QUALITY_LEVELS[i]] > QUALITY_SCALE[QUALITY_LEVELS[i - 1]]);
  }
  assert.equal(QUALITY_SCALE.off, 0);
  for (const q of QUALITY_LEVELS) assert.ok(QUALITY_LABELS[q]);
});

test('normalizeQuality rejects junk, scaleFor falls back to high', () => {
  assert.equal(normalizeQuality('ultra'), 'ultra');
  assert.equal(normalizeQuality('max'), null);
  assert.equal(normalizeQuality(undefined), null);
  assert.equal(scaleFor('bogus'), QUALITY_SCALE.high);
});

test('defaults: phones and reduced-motion start on normal, desktops on high', () => {
  assert.equal(defaultQuality({}), 'high');
  assert.equal(defaultQuality({ mobile: true }), 'normal');
  assert.equal(defaultQuality({ reduced: true }), 'normal');
});

test('shake only on high and above; arc caps grow with quality', () => {
  assert.equal(allowsShake('off'), false);
  assert.equal(allowsShake('normal'), false);
  for (const q of ['high', 'veryhigh', 'ultra']) assert.equal(allowsShake(q), true);
  assert.equal(maxArcsFor('off'), 0);
  assert.ok(maxArcsFor('ultra') > maxArcsFor('high'));
});
