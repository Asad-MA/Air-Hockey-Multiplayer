import test from 'node:test';
import assert from 'node:assert/strict';
import {
  midiToHz, layerLevels, tempoFor, shredRun, shredWindow, SHRED_SCALE, neededSamples, arpPitch, ARP_SEQ, moodFor, computeIntensity, smoothTo, isDanger, PROGRESSIONS, LEAD_MOTIFS, SCENES,
} from '../public/game-core/audio/musicTheory.js';

test('midiToHz: A4 = 440, octave doubles', () => {
  assert.equal(midiToHz(69), 440);
  assert.ok(Math.abs(midiToHz(81) - 880) < 1e-9);
});

test('layers stack up with intensity and never exceed 0..1', () => {
  const calm = layerLevels(0.05);
  const hot = layerLevels(1);
  assert.equal(calm.pad, 1);
  assert.equal(calm.kick, 0);
  assert.equal(calm.drive, 0);
  assert.equal(calm.rhythm, 0);
  for (const k of Object.keys(hot)) assert.equal(hot[k], 1);
  let prev = layerLevels(0);
  for (let i = 0.05; i <= 1; i += 0.05) {
    const cur = layerLevels(i);
    for (const k of Object.keys(cur)) {
      assert.ok(cur[k] >= prev[k] - 1e-12, `${k} must not drop as intensity rises`);
      assert.ok(cur[k] >= 0 && cur[k] <= 1);
    }
    prev = cur;
  }
});

test('mood follows the score difference', () => {
  assert.equal(moodFor(0), 'neutral');
  assert.equal(moodFor(1), 'neutral');
  assert.equal(moodFor(2), 'winning');
  assert.equal(moodFor(-2), 'losing');
  assert.equal(moodFor(-1), 'neutral');
});

test('intensity rises with action, a tight game, match point and the last seconds', () => {
  const idle = computeIntensity({ speed: 0 });
  const fast = computeIntensity({ speed: 900 });
  assert.ok(fast > idle);
  const tight = computeIntensity({ speed: 300, myScore: 3, oppScore: 3 });
  const early = computeIntensity({ speed: 300, myScore: 0, oppScore: 0 });
  assert.ok(tight > early);
  const matchPoint = computeIntensity({ speed: 300, myScore: 6, oppScore: 2, scoreLimit: 7 });
  assert.ok(matchPoint > early);
  const closing = computeIntensity({ speed: 300, remaining: 5 });
  const roomy = computeIntensity({ speed: 300, remaining: 200 });
  assert.ok(closing > roomy);
  assert.ok(computeIntensity({ speed: 1e9, myScore: 6, oppScore: 6, remaining: 1 }) <= 1);
});

test('danger: match point or final 15 seconds only', () => {
  assert.equal(isDanger({ myScore: 1, oppScore: 1, remaining: 100 }), false);
  assert.equal(isDanger({ myScore: 6, oppScore: 1, remaining: 100, scoreLimit: 7 }), true);
  assert.equal(isDanger({ myScore: 0, oppScore: 0, remaining: 12 }), true);
  assert.equal(isDanger({ myScore: 0, oppScore: 0, remaining: null }), false);
  assert.equal(isDanger({ myScore: 9, oppScore: 0, remaining: 100 }), false, 'timed matches have no match point');
});

test('smoothTo converges and is frame-rate independent', () => {
  let a = 0;
  for (let i = 0; i < 600; i++) a = smoothTo(a, 1, 1 / 60, 0.5);
  assert.ok(a > 0.999);
  let slow = 0; for (let i = 0; i < 30; i++) slow = smoothTo(slow, 1, 1 / 30, 0.5);
  let fastv = 0; for (let i = 0; i < 60; i++) fastv = smoothTo(fastv, 1, 1 / 60, 0.5);
  assert.ok(Math.abs(slow - fastv) < 1e-9);
});

test('every mood has a 4-chord loop and a lead motif per bar, inside the bar', () => {
  for (const mood of Object.keys(PROGRESSIONS)) {
    assert.equal(PROGRESSIONS[mood].length, 4);
    assert.equal(LEAD_MOTIFS[mood].length, 4);
    for (const bar of LEAD_MOTIFS[mood]) for (const [step, note, len, flag] of bar) {
      assert.ok(flag === undefined || flag === 'v' || flag === 'b');
      assert.ok(step >= 0 && step + len <= 16, 'note must end inside the bar');
      assert.ok(note > 40 && note < 100);
    }
  }
  for (const s of Object.values(SCENES)) assert.ok(PROGRESSIONS[s.mood] && s.bpm > 40);
});

test('tempo follows the heat of the match, bounded around the scene tempo', () => {
  assert.ok(tempoFor(126, 1) > tempoFor(126, 0.5));
  assert.ok(tempoFor(126, 0.5) > tempoFor(126, 0));
  assert.ok(Math.abs(tempoFor(100, 0) - 90) < 1e-9);
  assert.ok(Math.abs(tempoFor(100, 1) - 118) < 1e-9);
  assert.equal(tempoFor(100, 5), tempoFor(100, 1));
  assert.equal(tempoFor(100, -3), tempoFor(100, 0));
});

test('the guitar layers arrive in a musical order as the heat builds', () => {
  const order = ['kick', 'hat', 'bass', 'rhythm', 'snare', 'arp', 'lead', 'drive'];
  const firstAudible = (k) => { for (let i = 0; i <= 100; i++) if (layerLevels(i / 100)[k] > 0.05) return i; return 101; };
  const at = order.map(firstAudible);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] >= at[i - 1], `${order[i]} should not enter before ${order[i - 1]}`);
});

test('shred runs: 16 notes, in key, in range, deterministic, and they move fast across the neck', () => {
  for (const mood of ['neutral', 'winning', 'losing']) {
    for (let bar = 0; bar < 8; bar++) {
      const run = shredRun(mood, bar);
      assert.equal(run.length, 16);
      for (const n of run) { assert.ok(SHRED_SCALE.includes(n), `${n} must be in the pool`); assert.ok(n >= 60 && n <= 93); }
      assert.deepEqual(run, shredRun(mood, bar));
      assert.ok(new Set(run).size >= 6, 'a run should cover several different notes');
    }
  }
  assert.ok(Math.max(...shredRun('winning', 0)) > Math.max(...shredRun('neutral', 0)) - 12);
});

test('shred windows: second half of bars 2 and 4 when hot, every bar when blazing, never when calm', () => {
  assert.equal(shredWindow(0, 0.3), null);
  assert.equal(shredWindow(1, 0.3), null);
  assert.ok(shredWindow(1, 0.5) && shredWindow(3, 0.5));
  assert.equal(shredWindow(0, 0.5), null);
  assert.equal(shredWindow(2, 0.5), null);
  for (let b = 0; b < 4; b++) assert.deepEqual(shredWindow(b, 0.8), { start: 8, len: 8 });

  // the lead is fast: neutral / winning bars carry at least 12 notes, one per 16th, plus a held singing note
  for (const mood of ['neutral', 'winning']) for (const bar of LEAD_MOTIFS[mood]) {
    assert.ok(bar.length >= 12);
    assert.ok(bar[bar.length - 1][2] >= 4 && ['v', 'b'].includes(bar[bar.length - 1][3]));
  }
});

test('the sample inventory covers every pitch the scheduler can ask for', () => {
  const need = neededSamples();
  assert.ok(need.roots.length >= 5);
  const lead = new Set(need.lead.map(([m, f]) => `${m}:${f}`));
  for (const m of shredRun('winning', 1).concat(shredRun('neutral', 3), shredRun('losing', 2))) assert.ok(lead.has(`${m}:n`), `shred note ${m}`);
  const arp = new Set(need.arp);
  for (const prog of [[{ root: 45, tones: [0, 3, 7] }]]) for (const ch of prog) for (const i of ARP_SEQ) assert.ok(arp.has(arpPitch(ch, i)));
  assert.ok(need.lead.length < 120, 'keep the bank small');
});
