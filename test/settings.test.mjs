import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }, configurable: true });
globalThis.window = { matchMedia: () => ({ matches: false }) };

const fresh = (n) => import(`../public/game-core/utils/settings.js?case=${n}`);

test('defaults: high quality on desktop, music 50%, sfx 90%, not muted', async () => {
  store.clear();
  const { getSettings } = await fresh('defaults');
  assert.deepEqual({ ...getSettings() }, { quality: 'high', music: 0.5, sfx: 0.9, muted: false });
});

test('updates are validated, persisted and announced with the changed keys', async () => {
  store.clear();
  const { getSettings, updateSettings, onSettingsChange } = await fresh('update');
  const seen = [];
  const off = onSettingsChange((s, changed) => seen.push(changed.join(',')));
  updateSettings({ quality: 'ultra', music: 2, sfx: -1, muted: true });
  assert.equal(getSettings().quality, 'ultra');
  assert.equal(getSettings().music, 1);          // clamped
  assert.equal(getSettings().sfx, 0);
  assert.equal(getSettings().muted, true);
  updateSettings({ quality: 'bogus', muted: 'yes' });   // ignored
  assert.equal(getSettings().quality, 'ultra');
  assert.equal(getSettings().muted, true);
  updateSettings({ quality: 'ultra' });                  // unchanged -> no event
  assert.equal(seen.length, 1);
  off();
  updateSettings({ quality: 'off' });
  assert.equal(seen.length, 1, 'unsubscribed listeners are not called');
  const saved = JSON.parse(store.get('airhockey.settings.v1'));
  assert.equal(saved.quality, 'off');
});

test('saved settings load back; corrupt storage falls back to defaults', async () => {
  store.clear();
  store.set('airhockey.settings.v1', JSON.stringify({ quality: 'veryhigh', music: 0.2, sfx: 0.3, muted: true }));
  let { getSettings } = await fresh('load');
  assert.deepEqual({ ...getSettings() }, { quality: 'veryhigh', music: 0.2, sfx: 0.3, muted: true });
  store.set('airhockey.settings.v1', '{not json');
  ({ getSettings } = await fresh('corrupt'));
  assert.equal(getSettings().quality, 'high');
});

test('volumes saved by the previous audio-only store are migrated', async () => {
  store.clear();
  store.set('airhockey.audio.v1', JSON.stringify({ music: 0.1, sfx: 0.7, muted: true }));
  const { getSettings } = await fresh('migrate');
  assert.equal(getSettings().music, 0.1);
  assert.equal(getSettings().sfx, 0.7);
  assert.equal(getSettings().muted, true);
  assert.equal(getSettings().quality, 'high');
});
