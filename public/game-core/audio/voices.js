import { midiToHz } from './musicTheory.js';

/**
 * Every sound the game plays often (drums, guitars, bass, arp, pad, collision SFX) is synthesised ONCE here,
 * in an OfflineAudioContext (rendered off the main thread), into an AudioBuffer. The live engine then only
 * plays buffers: one BufferSource + one Gain per hit instead of 10-30 live oscillators / filters / distortion
 * nodes. That is what removes the crackling and the lag in the browser.
 */

const rand = (a, b) => a + Math.random() * (b - a);

/** Guitar-ish material is band-limited by the cabinet, so it renders at a lower rate (half the memory and CPU). */
export const SR_LOW = 22050;
export const SR_FULL = 44100;

function makeNoise(ctx, sec) {
  const buf = ctx.createBuffer(1, Math.max(1, Math.floor(ctx.sampleRate * sec)), ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

/** Sparse random clicks with tiny decays: the sound of electricity arcing. */
function makeCrackle(ctx, sec) {
  const n = Math.max(1, Math.floor(ctx.sampleRate * sec));
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let i = 0;
  while (i < n) {
    i += Math.floor(rand(0.002, 0.03) * ctx.sampleRate);
    const amp = Math.random() < 0.3 ? 1 : rand(0.2, 0.6);
    const len = Math.floor(rand(0.0004, 0.002) * ctx.sampleRate);
    for (let k = 0; k < len && i + k < n; k++) d[i + k] += (Math.random() * 2 - 1) * amp * (1 - k / len);
  }
  return buf;
}

function distCurve(k, bias = 0.08) {
  const n = 2048; const curve = new Float32Array(n);
  const off = Math.tanh(k * bias);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(k * (x + bias)) - off; }
  return curve;
}

/** Scale a rendered buffer to a target peak so every sample sits at a predictable level. */
function normalize(buf, peak = 0.8) {
  let max = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > max) max = v; } }
  if (max < 1e-6) return buf;
  const k = peak / max;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; }
  return buf;
}

/** Render `build(ctx, out, helpers)` for `seconds` and return the AudioBuffer. */
async function render(sr, seconds, build, { peak = 0.8 } = {}) {
  const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil(sr * seconds)), sr);
  const noise = makeNoise(ctx, Math.min(2, seconds + 0.1));
  const crackle = makeCrackle(ctx, Math.min(1, seconds + 0.1));
  const h = {
    noise, crackle,
    osc(type, freq, t, dur) { const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t); o.start(t); o.stop(t + dur + 0.05); return o; },
    noiseSrc(t, dur) { const s = ctx.createBufferSource(); s.buffer = noise; s.loop = true; s.start(t, Math.random() * 0.3); s.stop(t + dur + 0.05); return s; },
    crackleSrc(t, dur, rate = 1) { const s = ctx.createBufferSource(); s.buffer = crackle; s.loop = true; s.playbackRate.value = rate; s.start(t, Math.random() * 0.2); s.stop(t + dur + 0.05); return s; },
    env(param, t, peakV, attack, decay, floor = 0.0001) {
      param.setValueAtTime(floor, t);
      param.exponentialRampToValueAtTime(Math.max(floor * 2, peakV), t + attack);
      param.exponentialRampToValueAtTime(floor, t + attack + decay);
    },
  };
  build(ctx, ctx.destination, h);
  const buf = await ctx.startRendering();
  return peak ? normalize(buf, peak) : buf;
}

/** pre-gain -> high-pass -> mid shape -> distortion -> cabinet low-pass -> fizz notch. Same chain as a guitar amp. */
function amp(ctx, out, { hp = 90, lp = 5200, k = 10, mid = [2200, 3] }) {
  const input = ctx.createGain();
  const hpf = ctx.createBiquadFilter(); hpf.type = 'highpass'; hpf.frequency.value = hp;
  const pk = ctx.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = mid[0]; pk.gain.value = mid[1]; pk.Q.value = 0.9;
  const shaper = ctx.createWaveShaper(); shaper.curve = distCurve(k); shaper.oversample = '4x';
  const cab = ctx.createBiquadFilter(); cab.type = 'lowpass'; cab.frequency.value = lp; cab.Q.value = 0.8;
  const notch = ctx.createBiquadFilter(); notch.type = 'peaking'; notch.frequency.value = Math.min(6500, ctx.sampleRate * 0.4); notch.gain.value = -6; notch.Q.value = 1.2;
  input.connect(hpf).connect(pk).connect(shaper).connect(cab).connect(notch).connect(out);
  return input;
}

/* ───────────────────────── drums ───────────────────────── */

export const kick = () => render(SR_FULL, 0.4, (ctx, out, h) => {
  const o = h.osc('sine', 150, 0, 0.3); o.frequency.exponentialRampToValueAtTime(42, 0.12);
  const g = ctx.createGain(); h.env(g.gain, 0, 1, 0.002, 0.22); o.connect(g).connect(out);
  const click = ctx.createGain(); h.env(click.gain, 0, 0.3, 0.001, 0.015);
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2200;
  h.noiseSrc(0, 0.02).connect(hp).connect(click).connect(out);
}, { peak: 0.9 });

export const snare = () => render(SR_FULL, 0.4, (ctx, out, h) => {
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1400;
  const ng = ctx.createGain(); h.env(ng.gain, 0, 0.7, 0.001, 0.17);
  h.noiseSrc(0, 0.2).connect(hp).connect(ng).connect(out);
  const o = h.osc('triangle', 200, 0, 0.15); o.frequency.exponentialRampToValueAtTime(130, 0.08);
  const og = ctx.createGain(); h.env(og.gain, 0, 0.5, 0.001, 0.1); o.connect(og).connect(out);
}, { peak: 0.85 });

export const tom = () => render(SR_FULL, 0.5, (ctx, out, h) => {
  const o = h.osc('sine', 200, 0, 0.3); o.frequency.exponentialRampToValueAtTime(110, 0.2);
  const g = ctx.createGain(); h.env(g.gain, 0, 0.8, 0.002, 0.25); o.connect(g).connect(out);
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1800;
  const kg = ctx.createGain(); h.env(kg.gain, 0, 0.2, 0.001, 0.02);
  h.noiseSrc(0, 0.03).connect(hp).connect(kg).connect(out);
}, { peak: 0.85 });

export const hat = (open) => render(SR_FULL, open ? 0.3 : 0.1, (ctx, out, h) => {
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7500;
  const g = ctx.createGain(); h.env(g.gain, 0, 0.3, 0.001, open ? 0.12 : 0.035);
  h.noiseSrc(0, open ? 0.14 : 0.04).connect(hp).connect(g).connect(out);
}, { peak: 0.6 });

export const crash = () => render(SR_FULL, 1.9, (ctx, out, h) => {
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 4500;
  const g = ctx.createGain(); h.env(g.gain, 0, 0.3, 0.003, 1.5);
  h.noiseSrc(0, 1.6).connect(hp).connect(g).connect(out);
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 8200; bp.Q.value = 1.5;
  const sg = ctx.createGain(); h.env(sg.gain, 0, 0.18, 0.003, 1.1);
  h.noiseSrc(0, 1.2).connect(bp).connect(sg).connect(out);
}, { peak: 0.7 });

export const heartbeat = () => render(SR_LOW, 0.4, (ctx, out, h) => {
  const o = h.osc('sine', 62, 0, 0.3); o.frequency.exponentialRampToValueAtTime(38, 0.2);
  const g = ctx.createGain(); h.env(g.gain, 0, 0.8, 0.005, 0.22); o.connect(g).connect(out);
}, { peak: 0.9 });

/* ───────────────────────── guitars ───────────────────────── */

/**
 * Rhythm-guitar power chord (root + fifth + octave) through a distorted amp.
 * side L / R differ in tuning and timing so the two hard-panned players sound like two players.
 * open: sustained chord, muted: palm-muted chug.
 */
export const powerChord = (root, side, open) => render(SR_LOW, open ? 1.7 : 0.2, (ctx, out, h) => {
  const input = amp(ctx, out, open ? { hp: 90, lp: 5200, k: 14, mid: [2400, 3] } : { hp: 110, lp: 2700, k: 18, mid: [900, 2] });
  const det = (side === 'L' ? -7 : 7) + rand(-3, 3);
  const at = side === 'R' ? 0.008 : 0.001;
  const dur = open ? 1.6 : 0.16;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(0.3, at + 0.004);
  if (open) { g.gain.setValueAtTime(0.24, at + dur * 0.8); g.gain.linearRampToValueAtTime(0.0001, at + dur); }
  else g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  for (const semi of [0, 7, 12]) { const o = h.osc('sawtooth', midiToHz(root + semi), at, dur + 0.1); o.detune.value = det; o.connect(g); }
  g.connect(input);
}, { peak: 0.7 });

/**
 * Lead guitar note: pitch scoop / bend into the note, delayed vibrato, pick attack noise, through a bright, tight amp.
 * flag: 'n' plain, 'v' vibrato, 'b' bend up into the note.
 */
export const leadNote = (midi, flag) => render(SR_LOW, 1.35, (ctx, out, h) => {
  const input = amp(ctx, out, { hp: 260, lp: 6800, k: 7, mid: [2600, 6] });
  const f = midiToHz(midi);
  const from = Math.pow(2, -(flag === 'b' ? 2 : 0.6) / 12);
  const glide = flag === 'b' ? 0.09 : 0.03;
  const dur = 1.2;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, 0); g.gain.linearRampToValueAtTime(0.32, 0.006);
  g.gain.setValueAtTime(0.27, dur * 0.7); g.gain.linearRampToValueAtTime(0.0001, dur + 0.1);
  let vg = null;
  if (flag === 'v') {
    const vib = h.osc('sine', 5.6, 0, dur + 0.2);
    vg = ctx.createGain(); vg.gain.setValueAtTime(0, 0); vg.gain.setValueAtTime(0, 0.12); vg.gain.linearRampToValueAtTime(26, 0.4);   // cents
    vib.connect(vg);
  }
  for (const det of [-5, 5]) {
    const o = h.osc('sawtooth', f * from, 0, dur + 0.15); o.detune.value = det;
    o.frequency.setValueAtTime(f * from, 0); o.frequency.exponentialRampToValueAtTime(f, glide);
    if (vg) vg.connect(o.detune);
    o.connect(g);
  }
  g.connect(input);
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3000;
  const kg = ctx.createGain(); h.env(kg.gain, 0, 0.12, 0.001, 0.012);
  h.noiseSrc(0, 0.02).connect(hp).connect(kg).connect(input);
}, { peak: 0.7 });

/* ───────────────────────── bass, arp, pad ───────────────────────── */

export const bassNote = (midi) => render(SR_LOW, 0.5, (ctx, out, h) => {
  const f = midiToHz(midi); const dur = 0.4; const drive = 0.4;
  const o = h.osc('sawtooth', f, 0, dur); const sub = h.osc('sine', f, 0, dur);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 5;
  lp.frequency.setValueAtTime(260 + drive * 500, 0); lp.frequency.exponentialRampToValueAtTime(900 + drive * 1300, dur * 0.25); lp.frequency.exponentialRampToValueAtTime(200, dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, 0); g.gain.linearRampToValueAtTime(0.5, 0.008); g.gain.setValueAtTime(0.5, dur * 0.6); g.gain.linearRampToValueAtTime(0.0001, dur);
  const sg = ctx.createGain(); sg.gain.value = 0.7;
  o.connect(lp); lp.connect(g); sub.connect(sg).connect(g); g.connect(out);
}, { peak: 0.85 });

export const arpNote = (midi) => render(SR_LOW, 0.4, (ctx, out, h) => {
  const f = midiToHz(midi); const dur = 0.28;
  const o = h.osc('square', f, 0, dur); const o2 = h.osc('sawtooth', f * 1.003, 0, dur);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 3;
  lp.frequency.setValueAtTime(3800, 0); lp.frequency.exponentialRampToValueAtTime(500, dur);
  const g = ctx.createGain(); h.env(g.gain, 0, 0.5, 0.003, dur);
  const mix = ctx.createGain(); mix.gain.value = 0.5; o.connect(mix); o2.connect(mix); mix.connect(lp).connect(g).connect(out);
}, { peak: 0.7 });

/** Synth pad chord for one bar (root + tones + octave), slow filter sweep baked in. */
export const padChord = (root, tones) => render(SR_LOW, 3.6, (ctx, out) => {
  const dur = 3.0;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.7;
  lp.frequency.setValueAtTime(500, 0); lp.frequency.linearRampToValueAtTime(1700, dur * 0.5); lp.frequency.linearRampToValueAtTime(600, dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, 0); g.gain.linearRampToValueAtTime(0.32, 0.45); g.gain.setValueAtTime(0.32, dur - 0.5); g.gain.linearRampToValueAtTime(0.0001, dur + 0.5);
  const notes = tones.map((x) => root + 24 + x).concat([root + 12]);
  for (const m of notes) for (const det of [-8, 8]) {
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = midiToHz(m); o.detune.value = det; o.start(0); o.stop(dur + 0.6); o.connect(lp);
  }
  lp.connect(g).connect(out);
}, { peak: 0.6 });

/* ───────────────────────── electric zaps + collision SFX ───────────────────────── */

function buildZap(ctx, out, h, t, power, pitch = 1) {
  const dur = 0.1 + power * 0.22;
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.4;
  bp.frequency.setValueAtTime(7000 * pitch, t); bp.frequency.exponentialRampToValueAtTime(1400 * pitch, t + dur);
  const g = ctx.createGain(); h.env(g.gain, t, 0.5 * power + 0.15, 0.003, dur);
  h.noiseSrc(t, dur).connect(bp).connect(g).connect(out);
  const o = h.osc('sawtooth', 2200 * pitch, t, dur); o.frequency.exponentialRampToValueAtTime(260 * pitch, t + dur);
  const og = ctx.createGain(); h.env(og.gain, t, 0.16 * power + 0.03, 0.002, dur * 0.8);
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 500;
  o.connect(hp).connect(og).connect(out);
  const cg = ctx.createGain(); h.env(cg.gain, t, 0.5 * power + 0.1, 0.002, dur * 1.5);
  const ch = ctx.createBiquadFilter(); ch.type = 'highpass'; ch.frequency.value = 2500;
  h.crackleSrc(t, dur * 1.6, rand(0.8, 1.4)).connect(ch).connect(cg).connect(out);
}

/** An electric zap on its own (goal bursts, coins). `power` 0..1. */
export const zap = (power, pitch = 1) => render(SR_FULL, 0.1 + power * 0.22 + 0.4, (ctx, out, h) => buildZap(ctx, out, h, 0, power, pitch), { peak: 0.8 });

/** Puck vs paddle: punchy thud + metallic ping + click + zap. */
export const hitPaddle = (power) => render(SR_FULL, 0.75, (ctx, out, h) => {
  const thud = h.osc('sine', 190, 0, 0.2); thud.frequency.exponentialRampToValueAtTime(52, 0.14);
  const tg = ctx.createGain(); h.env(tg.gain, 0, 0.85 * (0.5 + power * 0.5), 0.003, 0.17); thud.connect(tg).connect(out);
  const ping = h.osc('triangle', 820 + power * 420, 0, 0.3); const ping2 = h.osc('square', (820 + power * 420) * 1.5, 0, 0.2);
  const pg = ctx.createGain(); h.env(pg.gain, 0, 0.16 * power + 0.04, 0.002, 0.26); const pg2 = ctx.createGain(); h.env(pg2.gain, 0, 0.05 * power, 0.002, 0.12);
  ping.connect(pg).connect(out); ping2.connect(pg2).connect(out);
  const click = ctx.createBiquadFilter(); click.type = 'highpass'; click.frequency.value = 3000;
  const kg = ctx.createGain(); h.env(kg.gain, 0, 0.35 * power + 0.08, 0.001, 0.025);
  h.noiseSrc(0, 0.03).connect(click).connect(kg).connect(out);
  buildZap(ctx, out, h, 0, 0.3 + power * 0.6, 1);
}, { peak: 0.9 });

/** Puck vs wall: a bright electric tick, lighter than a paddle hit. */
export const hitWall = (power) => render(SR_FULL, 0.5, (ctx, out, h) => {
  const o = h.osc('square', 1500 + rand(-120, 120), 0, 0.08); o.frequency.exponentialRampToValueAtTime(620, 0.06);
  const g = ctx.createGain(); h.env(g.gain, 0, 0.12 * power + 0.03, 0.001, 0.07);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4200;
  o.connect(lp).connect(g).connect(out);
  const th = h.osc('sine', 130, 0, 0.12); th.frequency.exponentialRampToValueAtTime(70, 0.08);
  const thg = ctx.createGain(); h.env(thg.gain, 0, 0.3 * power + 0.05, 0.002, 0.09); th.connect(thg).connect(out);
  buildZap(ctx, out, h, 0, 0.15 + power * 0.45, 1.25);
}, { peak: 0.8 });

/* ───────────────────────── goal sounds (sound effects, not music) ───────────────────────── */

/**
 * "GOAL!" for the player who scored: an impact, a stadium air-horn double blast, an electric zap burst and a crowd
 * cheer that swells and fades. No notes, no melody - it reads as a sports goal, not as a musical stinger.
 */
export const goalFor = () => render(SR_FULL, 2.8, (ctx, out, h) => {
  // impact
  const boom = h.osc('sine', 120, 0, 1.2); boom.frequency.exponentialRampToValueAtTime(38, 0.8);
  const bg = ctx.createGain(); h.env(bg.gain, 0, 0.95, 0.004, 0.9); boom.connect(bg).connect(out);

  // air horn: stacked saws with an amplitude rasp, two blasts
  const horn = (t0, len) => {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(0.4, t0 + 0.03);
    g.gain.setValueAtTime(0.4, t0 + len - 0.06); g.gain.linearRampToValueAtTime(0.0001, t0 + len + 0.12);
    const am = ctx.createGain(); am.gain.value = 0.78;
    const lfo = h.osc('sine', 27, t0, len + 0.3); const lg = ctx.createGain(); lg.gain.value = 0.22; lfo.connect(lg).connect(am.gain);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1300; bp.Q.value = 0.7;
    for (const [f, det] of [[415, -12], [415, 12], [520, -8], [520, 8], [830, 0]]) {
      const o = h.osc('sawtooth', f, t0, len + 0.3); o.detune.value = det; o.connect(bp);
    }
    bp.connect(am).connect(g).connect(out);
  };
  horn(0.03, 0.62); horn(0.8, 0.6);

  // electric zap burst on the impact
  buildZap(ctx, out, h, 0, 1, 1);

  // crowd cheer: two noise bands that swell, then fade
  for (const [freq, q, peak] of [[1700, 0.6, 0.34], [750, 0.8, 0.26]]) {
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, 0.1); g.gain.linearRampToValueAtTime(peak, 1.0); g.gain.setValueAtTime(peak, 1.4); g.gain.linearRampToValueAtTime(0.0001, 2.7);
    const trem = h.osc('sine', 7.5, 0, 2.8); const tg = ctx.createGain(); tg.gain.value = peak * 0.3; trem.connect(tg).connect(g.gain);
    h.noiseSrc(0.1, 2.6).connect(bp).connect(g).connect(out);
  }
}, { peak: 0.92 });

/**
 * The opponent scored: a low buzzer, a dropping "womp", and a disappointed crowd groan. Short and heavy, no melody.
 */
export const goalAgainst = () => render(SR_FULL, 2.2, (ctx, out, h) => {
  // buzzer: two close square waves beat against each other, filter closing
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 2;
  lp.frequency.setValueAtTime(1500, 0); lp.frequency.exponentialRampToValueAtTime(260, 0.9);
  const bz = ctx.createGain();
  bz.gain.setValueAtTime(0.0001, 0); bz.gain.linearRampToValueAtTime(0.42, 0.015); bz.gain.setValueAtTime(0.42, 0.5); bz.gain.linearRampToValueAtTime(0.0001, 1.0);
  for (const f of [104, 100, 208]) { const o = h.osc('square', f, 0, 1.1); o.frequency.exponentialRampToValueAtTime(f * 0.72, 0.9); o.connect(lp); }
  lp.connect(bz).connect(out);

  // womp: a heavy dropping sine
  const w = h.osc('sine', 150, 0, 1); w.frequency.exponentialRampToValueAtTime(42, 0.7);
  const wg = ctx.createGain(); h.env(wg.gain, 0, 0.9, 0.006, 0.8); w.connect(wg).connect(out);

  // crowd groan: noise band sliding down
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.9;
  bp.frequency.setValueAtTime(1000, 0.1); bp.frequency.exponentialRampToValueAtTime(320, 1.7);
  const cg = ctx.createGain();
  cg.gain.setValueAtTime(0.0001, 0.1); cg.gain.linearRampToValueAtTime(0.3, 0.5); cg.gain.linearRampToValueAtTime(0.0001, 1.9);
  h.noiseSrc(0.1, 1.9).connect(bp).connect(cg).connect(out);

  buildZap(ctx, out, h, 0.02, 0.5, 0.6);
}, { peak: 0.9 });
