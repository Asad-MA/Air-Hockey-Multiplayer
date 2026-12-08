import {
  midiToHz, layerLevels, computeIntensity, isDanger, moodFor, smoothTo, tempoFor, PROGRESSIONS, LEAD_MOTIFS, SCENES,
} from './musicTheory.js';
import { getSettings, updateSettings, onSettingsChange } from '../utils/settings.js';

/**
 * Neon audio engine: every sound is synthesised with Web Audio, so there are no audio files to
 * download (the old music tracks were ~7.5 MB) and the music can react to the match.
 *
 *  SFX    : electric zaps, puck/paddle/wall collisions, goal surges, countdown, win/lose stingers
 *  MUSIC  : an adaptive synthwave score. Layers (pad, kick, hats, bass, arp, clap, lead, drive) fade in
 *           and out with the "intensity" of the match, the harmony changes with who is winning, and
 *           one-shot cues (riser, goal stingers, pause filter) follow the situation – like a game
 *           score that is aware of what is going on.
 *
 * Use `getAudio(scene)`: one engine per Phaser game, shared by all scenes. Every method is a silent
 * no-op while audio is unavailable/locked, so callers never need to guard.
 */

const STEPS = 16;                    // 16th notes per bar
const LOOKAHEAD = 0.18;              // seconds scheduled ahead
const TICK_MS = 25;
const KICK_SPARSE = [0, 8];
const KICK_FLOOR = [0, 4, 8, 12];
const KICK_DOUBLE = [0, 2, 3, 4, 6, 8, 10, 11, 12, 14];      // double-bass pattern for the hottest moments
const GALLOP = [0, 1, 3, 4, 5, 7, 8, 9, 11, 12, 13, 15];     // palm-muted gallop riff

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

class NeonAudio {
  constructor(soundManager) {
    this.sm = soundManager;
    this.ctx = (soundManager && soundManager.context) || null;
    this.enabled = !!(this.ctx && this.ctx.createGain);
    this.prefs = getSettings();
    this.accents = [];
    this.pendingCrash = false;
    this.gtrInputs = [];
    this.sceneName = 'off';
    this.mood = 'neutral';
    this.intensity = 0;
    this.targetIntensity = 0;
    this.paused = false;
    this.step = 0;
    this.bar = 0;
    this.nextTime = 0;
    this.lastTick = performance.now();
    this.lastSfx = {};
    this.listeners = new Set();
    if (!this.enabled) return;

    this.build();
    this.offSettings = onSettingsChange(() => { this.applyVolumes(); this.listeners.forEach((fn) => fn(this)); });
    this.timer = setInterval(() => this.tick(), TICK_MS);
    // Keyboard shortcut: M toggles sound everywhere.
    this.onKey = (e) => { if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey && !/INPUT|TEXTAREA/.test((e.target && e.target.tagName) || '')) this.toggleMute(); };
    window.addEventListener('keydown', this.onKey);
  }

  /* ───────────────────────── graph ───────────────────────── */

  build() {
    const c = this.ctx;
    this.master = c.createGain();
    this.comp = c.createDynamicsCompressor();
    this.comp.threshold.value = -14; this.comp.knee.value = 12; this.comp.ratio.value = 4;
    this.comp.attack.value = 0.003; this.comp.release.value = 0.2;
    // brick-wall style limiter so stacked zaps / stingers never clip
    this.limiter = c.createDynamicsCompressor();
    this.limiter.threshold.value = -4; this.limiter.knee.value = 0; this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001; this.limiter.release.value = 0.08;
    this.trim = c.createGain(); this.trim.gain.value = 0.8;
    this.master.connect(this.comp).connect(this.limiter).connect(this.trim).connect(c.destination);

    this.sfxBus = c.createGain();
    this.musicBus = c.createGain();
    this.musicFilter = c.createBiquadFilter();
    this.musicFilter.type = 'lowpass'; this.musicFilter.frequency.value = 18000; this.musicFilter.Q.value = 0.5;
    this.musicMix = c.createGain();
    this.heatGain = c.createGain();          // the whole band gets a little louder as the match heats up
    this.musicMix.connect(this.heatGain).connect(this.musicFilter).connect(this.musicBus).connect(this.master);
    this.sfxBus.connect(this.master);

    // shared effects
    this.reverb = c.createConvolver();
    this.reverb.buffer = this.makeImpulse(2.4, 2.6);
    this.reverbIn = c.createGain(); this.reverbIn.gain.value = 0.5;
    this.reverbIn.connect(this.reverb);
    const wet = c.createGain(); wet.gain.value = 0.7;
    this.reverb.connect(wet).connect(this.musicFilter);
    this.sfxVerb = c.createGain(); this.sfxVerb.gain.value = 0.25;
    this.sfxVerb.connect(this.reverb);

    this.delay = c.createDelay(1.5); this.delay.delayTime.value = 0.36;
    const fb = c.createGain(); fb.gain.value = 0.38;
    const dl = c.createBiquadFilter(); dl.type = 'lowpass'; dl.frequency.value = 2600;
    this.delayIn = c.createGain(); this.delayIn.gain.value = 0.5;
    this.delayIn.connect(this.delay); this.delay.connect(dl); dl.connect(fb); fb.connect(this.delay);
    const dw = c.createGain(); dw.gain.value = 0.55; dl.connect(dw).connect(this.musicFilter);

    // music layers: layerGain -> (tonal layers pass through the sidechain "duck") -> mix
    this.duck = c.createGain(); this.duck.connect(this.musicMix);
    this.layers = {};
    for (const name of ['pad', 'kick', 'hat', 'snare', 'bass', 'rhythm', 'arp', 'lead']) {
      const g = c.createGain(); g.gain.value = 0;
      g.connect(['pad', 'arp'].includes(name) ? this.duck : this.musicMix);      // only the synths pump with the kick; guitars stay solid
      this.layers[name] = g;
    }
    this.buildGuitars();

    // shared noise + crackle buffers
    this.noise = this.makeNoise(1.5);
    this.crackle = this.makeCrackle(0.6);
    this.applyVolumes();
  }

  makeNoise(sec) {
    const c = this.ctx; const buf = c.createBuffer(1, Math.floor(c.sampleRate * sec), c.sampleRate);
    const d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  /** Sparse random clicks with tiny decays = the sound of electricity arcing. */
  makeCrackle(sec) {
    const c = this.ctx; const n = Math.floor(c.sampleRate * sec);
    const buf = c.createBuffer(1, n, c.sampleRate); const d = buf.getChannelData(0);
    let i = 0;
    while (i < n) {
      i += Math.floor(rand(0.002, 0.03) * c.sampleRate);
      const amp = Math.random() < 0.3 ? 1 : rand(0.2, 0.6);
      const len = Math.floor(rand(0.0004, 0.002) * c.sampleRate);
      for (let k = 0; k < len && i + k < n; k++) d[i + k] += (Math.random() * 2 - 1) * amp * (1 - k / len);
    }
    return buf;
  }

  makeImpulse(sec, decay) {
    const c = this.ctx; const n = Math.floor(c.sampleRate * sec);
    const buf = c.createBuffer(2, n, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, decay);
    }
    return buf;
  }

  /* ───────────────────────── prefs / state ───────────────────────── */

  applyVolumes() {
    if (!this.enabled) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.prefs.muted ? 0 : 1, t, 0.03);
    this.musicBus.gain.setTargetAtTime(this.prefs.music, t, 0.05);
    this.sfxBus.gain.setTargetAtTime(this.prefs.sfx, t, 0.05);
  }

  get muted() { return !!this.prefs.muted; }

  /** True once the browser lets us make noise (first user gesture). */
  get unlocked() { return this.enabled && this.ctx.state === 'running'; }

  toggleMute() {
    updateSettings({ muted: !this.prefs.muted });       // listeners (below) re-apply volumes and notify the UI
    if (!this.prefs.muted) this.nextTime = 0;           // resync the scheduler
  }

  setVolumes({ music, sfx } = {}) {
    updateSettings({ ...(music != null ? { music } : {}), ...(sfx != null ? { sfx } : {}) });
  }

  /** UI hook: called when mute / unlock state changes. Returns an unsubscribe function. */
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  resume() {
    if (this.enabled && this.ctx.state === 'suspended') this.ctx.resume().then(() => this.listeners.forEach((fn) => fn(this))).catch(() => {});
  }

  /** Rate limit for spammy sounds (many hits in one frame). */
  gate(name, ms) {
    const now = performance.now();
    if (now - (this.lastSfx[name] || 0) < ms) return false;
    this.lastSfx[name] = now; return true;
  }

  canPlay() { return this.enabled && this.ctx.state === 'running' && !this.prefs.muted; }

  /* ───────────────────────── low-level voices ───────────────────────── */

  env(param, t, peak, attack, decay, floor = 0.0001) {
    param.cancelScheduledValues(t);
    param.setValueAtTime(floor, t);
    param.exponentialRampToValueAtTime(Math.max(floor * 2, peak), t + attack);
    param.exponentialRampToValueAtTime(floor, t + attack + decay);
  }

  /** Connects a node chain to the SFX bus, optionally through a stereo panner. */
  sfxOut(node, pan = 0, verb = 0) {
    let out = node;
    if (this.ctx.createStereoPanner && pan) {
      const p = this.ctx.createStereoPanner(); p.pan.value = clamp(pan, -1, 1); out.connect(p); out = p;
    }
    out.connect(this.sfxBus);
    if (verb) { const s = this.ctx.createGain(); s.gain.value = verb; out.connect(s).connect(this.sfxVerb); }
  }

  osc(type, freq, t, dur) {
    const o = this.ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
    o.start(t); o.stop(t + dur + 0.05); return o;
  }

  noiseSrc(t, dur, offset = Math.random() * 0.5) {
    const s = this.ctx.createBufferSource(); s.buffer = this.noise; s.loop = true;
    s.start(t, offset); s.stop(t + dur + 0.05); return s;
  }

  crackleSrc(t, dur, rate = 1) {
    const s = this.ctx.createBufferSource(); s.buffer = this.crackle; s.loop = true; s.playbackRate.value = rate;
    s.start(t, Math.random() * 0.3); s.stop(t + dur + 0.05); return s;
  }

  /* ───────────────────────── SFX ───────────────────────── */

  /** The core electric sound: a bright filtered noise burst + falling buzz + arcing crackle. */
  zap(t, power = 0.6, { pan = 0, pitch = 1, verb = 0.2 } = {}) {
    const c = this.ctx; const dur = 0.1 + power * 0.22;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(7000 * pitch, t); bp.frequency.exponentialRampToValueAtTime(1400 * pitch, t + dur);
    const g = c.createGain(); this.env(g.gain, t, 0.5 * power + 0.15, 0.003, dur);
    this.noiseSrc(t, dur).connect(bp).connect(g);
    // electric buzz
    const o = this.osc('sawtooth', 2200 * pitch, t, dur);
    o.frequency.exponentialRampToValueAtTime(260 * pitch, t + dur);
    const og = c.createGain(); this.env(og.gain, t, 0.16 * power + 0.03, 0.002, dur * 0.8);
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 500;
    o.connect(hp).connect(og);
    // crackle tail
    const cg = c.createGain(); this.env(cg.gain, t, 0.5 * power + 0.1, 0.002, dur * 1.5);
    const ch = c.createBiquadFilter(); ch.type = 'highpass'; ch.frequency.value = 2500;
    this.crackleSrc(t, dur * 1.6, rand(0.8, 1.4)).connect(ch).connect(cg);
    const mix = c.createGain(); g.connect(mix); og.connect(mix); cg.connect(mix);
    this.sfxOut(mix, pan, verb);
  }

  /** Puck vs paddle: punchy thud + metallic ping + zap. */
  hitPaddle(speed = 300, { pan = 0 } = {}) {
    if (!this.canPlay() || !this.gate('hp', 28)) return;
    const c = this.ctx; const t = c.currentTime; const p = clamp(speed / 700, 0.15, 1);
    const thud = this.osc('sine', 190, t, 0.2); thud.frequency.exponentialRampToValueAtTime(52, t + 0.14);
    const tg = c.createGain(); this.env(tg.gain, t, 0.85 * (0.5 + p * 0.5), 0.003, 0.17);
    thud.connect(tg);
    const ping = this.osc('triangle', 820 + p * 420, t, 0.3);
    const ping2 = this.osc('square', (820 + p * 420) * 1.5, t, 0.2);
    const pg = c.createGain(); this.env(pg.gain, t, 0.16 * p + 0.04, 0.002, 0.26);
    const pg2 = c.createGain(); this.env(pg2.gain, t, 0.05 * p, 0.002, 0.12);
    ping.connect(pg); ping2.connect(pg2);
    const click = c.createBiquadFilter(); click.type = 'highpass'; click.frequency.value = 3000;
    const kg = c.createGain(); this.env(kg.gain, t, 0.35 * p + 0.08, 0.001, 0.025);
    this.noiseSrc(t, 0.03).connect(click).connect(kg);
    const mix = c.createGain(); [tg, pg, pg2, kg].forEach((n) => n.connect(mix));
    this.sfxOut(mix, pan, 0.15);
    this.zap(t, 0.3 + p * 0.6, { pan, pitch: 1 });
    this.accent('p', p);          // the band answers on the next 16th
  }

  /** Puck vs wall: bright electric tick, a little lighter than a paddle hit. */
  hitWall(speed = 300, { pan = 0 } = {}) {
    if (!this.canPlay() || !this.gate('hw', 28)) return;
    const c = this.ctx; const t = c.currentTime; const p = clamp(speed / 700, 0.1, 1);
    const o = this.osc('square', 1500 + rand(-120, 120), t, 0.08); o.frequency.exponentialRampToValueAtTime(620, t + 0.06);
    const g = c.createGain(); this.env(g.gain, t, 0.12 * p + 0.03, 0.001, 0.07);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4200;
    o.connect(lp).connect(g);
    const th = this.osc('sine', 130, t, 0.12); th.frequency.exponentialRampToValueAtTime(70, t + 0.08);
    const thg = c.createGain(); this.env(thg.gain, t, 0.3 * p + 0.05, 0.002, 0.09);
    th.connect(thg);
    const mix = c.createGain(); g.connect(mix); thg.connect(mix);
    this.sfxOut(mix, pan, 0.1);
    this.zap(t, 0.15 + p * 0.45, { pan, pitch: 1.25, verb: 0.1 });
    this.accent('w', p);
  }

  /** One-shot lead-guitar glide through the SFX amp (squeals, dive bombs). */
  sfxGuitar(t, f0, f1, dur, vel = 0.9, vibrato = true) {
    const c = this.ctx;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.3 * vel, t + 0.01);
    g.gain.setValueAtTime(0.25 * vel, t + dur * 0.75); g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.1);
    let vib = null;
    if (vibrato) { vib = this.osc('sine', 5.8, t, dur + 0.2); const vg = c.createGain(); vg.gain.setValueAtTime(0, t); vg.gain.setValueAtTime(0, t + dur * 0.4); vg.gain.linearRampToValueAtTime(30, t + dur * 0.8); vib.connect(vg); vib.vg = vg; }
    for (const det of [-5, 5]) {
      const o = this.osc('sawtooth', f0, t, dur + 0.2); o.detune.value = det;
      o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur * 0.55);
      if (vib) vib.vg.connect(o.detune);
      o.connect(g);
    }
    g.connect(this.gtr.sfx.input);
  }

  /** One-shot power chord through the SFX amp. `intervals` lets the loss sting use a tritone. */
  sfxChord(t, root, dur, intervals = [0, 7, 12], vel = 1) {
    const c = this.ctx;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.3 * vel, t + 0.005);
    g.gain.setValueAtTime(0.22 * vel, t + dur * 0.6); g.gain.linearRampToValueAtTime(0.0001, t + dur);
    for (const i of intervals) for (const det of [-7, 7]) {
      const o = this.osc('sawtooth', midiToHz(root + i), t, dur + 0.1); o.detune.value = det; o.connect(g);
    }
    g.connect(this.gtr.sfx.input);
  }

  /** Goal: a big surge. `mine` = the player scored. */
  goal(mine) {
    if (!this.canPlay()) return;
    const c = this.ctx; const t = c.currentTime;
    const boom = this.osc('sine', 120, t, 1.2); boom.frequency.exponentialRampToValueAtTime(34, t + 0.9);
    const bg = c.createGain(); this.env(bg.gain, t, 1, 0.004, 1.0);
    boom.connect(bg);
    // swoosh
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2;
    bp.frequency.setValueAtTime(400, t); bp.frequency.exponentialRampToValueAtTime(9000, t + 0.5);
    const sg = c.createGain(); this.env(sg.gain, t, 0.45, 0.12, 0.6);
    this.noiseSrc(t, 0.8).connect(bp).connect(sg);
    const mix = c.createGain(); bg.connect(mix); sg.connect(mix);
    this.sfxOut(mix, 0, 0.4);
    for (let i = 0; i < 4; i++) this.zap(t + i * 0.09, 0.95 - i * 0.12, { pitch: mine ? 1 + i * 0.06 : 1 - i * 0.08, verb: 0.35 });
    // stinger: up-arp when scoring, falling detuned saws when conceding
    const notes = mine ? [69, 72, 76, 81, 84] : [64, 62, 59, 57, 52];
    notes.forEach((m, i) => {
      const at = t + 0.12 + i * 0.085;
      for (const det of mine ? [0, 7] : [-9, 9]) {
        const o = this.osc(mine ? 'sawtooth' : 'sawtooth', midiToHz(m), at, 0.5); o.detune.value = det;
        const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = mine ? 4200 : 1500;
        const g = c.createGain(); this.env(g.gain, at, mine ? 0.12 : 0.1, 0.008, mine ? 0.32 : 0.45);
        o.connect(lp).connect(g); this.sfxOut(g, 0, 0.35);
      }
    });
    if (mine) { this.sfxChord(t + 0.05, 45, 1.2, [0, 7, 12], 1); this.sfxGuitar(t + 0.15, midiToHz(76), midiToHz(88), 1.1, 1); }
    else { this.sfxChord(t + 0.02, 40, 1.4, [0, 6, 12], 1); this.sfxGuitar(t + 0.1, midiToHz(69), midiToHz(30), 1.2, 0.9, false); }     // tritone + dive bomb
    this.musicHit(mine ? 'goalFor' : 'goalAgainst');
  }

  countdownTick(last = false) {
    if (!this.canPlay()) return;
    const t = this.ctx.currentTime;
    const f = last ? 880 : 660;
    for (const [mul, type, peak] of [[1, 'sine', 0.3], [2, 'square', 0.05]]) {
      const o = this.osc(type, f * mul, t, 0.25); const g = this.ctx.createGain();
      this.env(g.gain, t, peak, 0.004, 0.2); o.connect(g); this.sfxOut(g, 0, 0.2);
    }
    this.zap(t, 0.35, { pitch: 1.3 });
  }

  countdownGo() {
    if (!this.canPlay()) return;
    const c = this.ctx; const t = c.currentTime;
    [57, 64, 69, 76].forEach((m, i) => {
      const o = this.osc('sawtooth', midiToHz(m), t, 0.7); const lp = c.createBiquadFilter(); lp.type = 'lowpass';
      lp.frequency.setValueAtTime(5000, t); lp.frequency.exponentialRampToValueAtTime(600, t + 0.6);
      const g = c.createGain(); this.env(g.gain, t + i * 0.02, 0.1, 0.005, 0.6);
      o.connect(lp).connect(g); this.sfxOut(g, 0, 0.4);
    });
    this.impact(t);
    this.zap(t, 1);
    this.sfxChord(t, 45, 1.0, [0, 7, 12], 1);
  }

  impact(t) {
    const o = this.osc('sine', 110, t, 0.9); o.frequency.exponentialRampToValueAtTime(30, t + 0.7);
    const g = this.ctx.createGain(); this.env(g.gain, t, 0.9, 0.004, 0.8); o.connect(g); this.sfxOut(g, 0, 0.3);
  }

  /** Match found / UI confirm: rising sweep into a bright chord. */
  matchFound() {
    if (!this.canPlay()) return;
    const c = this.ctx; const t = c.currentTime;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 3;
    bp.frequency.setValueAtTime(300, t); bp.frequency.exponentialRampToValueAtTime(7000, t + 0.45);
    const g = c.createGain(); this.env(g.gain, t, 0.4, 0.25, 0.25);
    this.noiseSrc(t, 0.5).connect(bp).connect(g); this.sfxOut(g, 0, 0.3);
    [57, 64, 69, 72, 76].forEach((m) => {
      const at = t + 0.42; const o = this.osc('sawtooth', midiToHz(m), at, 0.9);
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
      const cg = c.createGain(); this.env(cg.gain, at, 0.08, 0.01, 0.8); o.connect(lp).connect(cg); this.sfxOut(cg, 0, 0.45);
    });
    this.impact(t + 0.42);
    this.zap(t + 0.42, 0.9);
    this.zap(t + 0.5, 0.6, { pitch: 1.4 });
  }

  uiClick() {
    if (!this.canPlay() || !this.gate('ui', 60)) return;
    const t = this.ctx.currentTime; const o = this.osc('square', 1200, t, 0.06); o.frequency.exponentialRampToValueAtTime(1800, t + 0.04);
    const g = this.ctx.createGain(); this.env(g.gain, t, 0.07, 0.002, 0.05); o.connect(g); this.sfxOut(g);
  }

  coin(pitch = 1) {
    if (!this.canPlay()) return;
    const t = this.ctx.currentTime;
    [[988, 0, 0.07], [1319, 0.06, 0.18]].forEach(([f, at, d]) => {
      const o = this.osc('triangle', f * pitch, t + at, d); const g = this.ctx.createGain();
      this.env(g.gain, t + at, 0.12, 0.008, d); o.connect(g); this.sfxOut(g, 0, 0.2);
    });
    if (this.gate('coinzap', 90)) this.zap(t, 0.15, { pitch: 1.8, verb: 0.1 });
  }

  win() {
    if (!this.canPlay()) return;
    const c = this.ctx; const t = c.currentTime;
    [[69, 0], [72, 0.11], [76, 0.22], [81, 0.33], [84, 0.5]].forEach(([m, at]) => {
      for (const det of [-6, 6]) {
        const o = this.osc('sawtooth', midiToHz(m), t + at, 0.9); o.detune.value = det;
        const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5000;
        const g = c.createGain(); this.env(g.gain, t + at, 0.1, 0.01, m === 84 ? 0.9 : 0.3);
        o.connect(lp).connect(g); this.sfxOut(g, 0, 0.4);
      }
    });
    this.impact(t + 0.5); this.zap(t + 0.5, 1); this.zap(t + 0.62, 0.7, { pitch: 1.5 });
    this.sfxChord(t + 0.5, 48, 1.6, [0, 7, 12], 1); this.sfxGuitar(t + 0.55, midiToHz(81), midiToHz(88), 1.2, 0.9);
  }

  lose() {
    if (!this.canPlay()) return;
    const c = this.ctx; const t = c.currentTime;
    [[64, 0], [60, 0.2], [57, 0.4], [52, 0.65]].forEach(([m, at]) => {
      for (const det of [-12, 12]) {
        const o = this.osc('sawtooth', midiToHz(m), t + at, 0.8); o.detune.value = det;
        const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(1800, t + at); lp.frequency.exponentialRampToValueAtTime(300, t + at + 0.7);
        const g = c.createGain(); this.env(g.gain, t + at, 0.1, 0.01, 0.6);
        o.connect(lp).connect(g); this.sfxOut(g, 0, 0.5);
      }
    });
    this.zap(t, 0.5, { pitch: 0.6 });
    this.sfxChord(t, 38, 1.8, [0, 6, 12], 0.9);
  }

  pauseSfx(on) {
    if (!this.canPlay()) return;
    const t = this.ctx.currentTime; const o = this.osc('sawtooth', on ? 600 : 150, t, 0.4);
    o.frequency.exponentialRampToValueAtTime(on ? 90 : 700, t + 0.35);
    const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800;
    const g = this.ctx.createGain(); this.env(g.gain, t, 0.1, 0.02, 0.35); o.connect(lp).connect(g); this.sfxOut(g, 0, 0.3);
  }

  /* ───────────────────────── music control ───────────────────────── */

  /** 'lobby' | 'match' | 'victory' | 'defeat' | 'off' */
  setScene(name) {
    if (name === this.sceneName) return;
    this.sceneName = name;
    this.accents.length = 0;
    if (name === 'off') { this.targetIntensity = 0; return; }
    const s = SCENES[name];
    this.mood = s.mood;
    this.targetIntensity = s.base;
    if (this.intensity < 0.05) this.intensity = Math.min(s.base, 0.1);
    this.nextTime = 0;                 // start the new scene on the next bar
    this.step = 0; this.bar = 0;
    this.paused = false;
    this.danger = false;
  }

  /** Feed the situation; the engine smooths and maps it to layers, tempo and mood. */
  setSituation(s) {
    if (this.sceneName !== 'match') return;
    this.mood = moodFor((s.myScore || 0) - (s.oppScore || 0));
    this.danger = isDanger(s);
    this.targetIntensity = this.paused ? 0.08 : computeIntensity(s);
  }

  setIntensity(v) { if (this.sceneName !== 'off') this.targetIntensity = clamp(v, 0, 1); }

  /** Pause / reconnect: the band drops out and the rest is a muffled pad. */
  setPaused(on) {
    if (this.paused === on) return;
    this.paused = on;
    if (on) this.targetIntensity = 0.08;
    this.pauseSfx(on);
  }

  /**
   * A collision happened: the band answers on the next 16th note (so it stays in time with the music).
   * 'p' = puck hit a paddle -> open power-chord stab (+ tom / crash on hard hits); 'w' = wall -> palm-muted chug.
   */
  accent(kind, power) {
    if (this.sceneName !== 'match' || this.paused || !this.canPlay()) return;
    if (this.accents.length < 6) this.accents.push({ kind, power: clamp(power, 0, 1), at: performance.now() });
  }

  /** Riser: noise + saw sweep + a rising guitar squeal building over `sec`, ending on the beat the countdown hits "Go". */
  riser(sec = 3) {
    if (!this.canPlay()) return;
    const c = this.ctx; const t = c.currentTime;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 4;
    bp.frequency.setValueAtTime(250, t); bp.frequency.exponentialRampToValueAtTime(9000, t + sec);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.4, t + sec); g.gain.linearRampToValueAtTime(0, t + sec + 0.04);
    this.noiseSrc(t, sec + 0.1).connect(bp).connect(g);
    const o = this.osc('sawtooth', 110, t, sec + 0.1); o.frequency.exponentialRampToValueAtTime(1100, t + sec);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(400, t); lp.frequency.exponentialRampToValueAtTime(5000, t + sec);
    const og = c.createGain(); og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(0.12, t + sec); og.gain.linearRampToValueAtTime(0, t + sec + 0.04);
    o.connect(lp).connect(og);
    const mix = c.createGain(); g.connect(mix); og.connect(mix); this.sfxOut(mix, 0, 0.25);
    // feedback squeal sweeping up through the lead amp
    const sq = this.osc('sawtooth', midiToHz(64), t, sec + 0.1); sq.frequency.exponentialRampToValueAtTime(midiToHz(88), t + sec);
    const sg = c.createGain(); sg.gain.setValueAtTime(0.0001, t); sg.gain.exponentialRampToValueAtTime(0.5, t + sec * 0.9); sg.gain.linearRampToValueAtTime(0, t + sec + 0.04);
    sq.connect(sg).connect(this.gtr.sfx.input);
    this.musicDuckTo(0.35, sec);
  }

  musicDuckTo(level, sec) {
    if (!this.enabled) return;
    const t = this.ctx.currentTime; const p = this.musicMix.gain;
    p.cancelScheduledValues(t); p.setValueAtTime(p.value, t); p.linearRampToValueAtTime(level, t + 0.15);
    p.linearRampToValueAtTime(1, t + sec + 0.3);
  }

  /** Dip the score under a stinger and fall back in. */
  musicHit(kind) {
    if (!this.enabled) return;
    const t = this.ctx.currentTime; const p = this.musicMix.gain;
    p.cancelScheduledValues(t); p.setValueAtTime(p.value, t); p.linearRampToValueAtTime(0.18, t + 0.04); p.linearRampToValueAtTime(1, t + (kind === 'goalFor' ? 1.8 : 2.6));
    const f = this.musicFilter.frequency;      // conceding: the filter dips and slowly reopens
    if (kind === 'goalAgainst') { this.filterBusyUntil = t + 3; f.cancelScheduledValues(t); f.setValueAtTime(700, t); f.exponentialRampToValueAtTime(18000, t + 3); }
    this.pendingCrash = true;                  // the band re-enters with a crash + power chord on the next bar line
  }

  /* ───────────────────────── scheduler ───────────────────────── */

  tick() {
    if (!this.enabled) return;
    const now = performance.now(); const dt = (now - this.lastTick) / 1000; this.lastTick = now;
    const c = this.ctx;
    if (c.state !== 'running') return;

    const scene = SCENES[this.sceneName];
    this.intensity = smoothTo(this.intensity, this.targetIntensity, dt, this.paused ? 0.3 : this.targetIntensity > this.intensity ? 0.9 : 1.8);

    // layers follow the (smoothed) intensity
    const t = c.currentTime;
    const lv = layerLevels(scene ? this.intensity : 0);
    if (this.sceneName === 'defeat') { lv.rhythm = Math.max(lv.rhythm, 0.5); lv.lead = Math.max(lv.lead, 0.45); }   // slow, doomy guitars
    const master = scene ? 1 : 0;
    const base = { pad: 0.42, kick: 0.9, hat: 0.3, snare: 0.75, bass: 0.6, rhythm: 0.6, arp: 0.2, lead: 0.55 };
    for (const k of Object.keys(this.layers)) this.layers[k].gain.setTargetAtTime(lv[k] * base[k] * master, t, 0.12);

    this.heatGain.gain.setTargetAtTime(0.72 + 0.28 * this.intensity, t, 0.3);
    // amps get hotter with the heat of the match
    const drive = 0.5 + 0.5 * this.intensity;
    for (const input of this.gtrInputs) input.gain.setTargetAtTime(drive, t, 0.2);

    if (!this.paused) {
      const cut = 900 + (scene ? scene.brightness : 0.5) * 17000 * (0.35 + 0.65 * this.intensity);
      if (!this.filterBusyUntil || t > this.filterBusyUntil) this.musicFilter.frequency.setTargetAtTime(Math.min(18000, cut), t, 0.3);
    } else {
      this.musicFilter.frequency.setTargetAtTime(420, t, 0.12);
    }

    if (!scene || this.prefs.muted) { this.nextTime = 0; return; }
    if (!this.nextTime || this.nextTime < t - 0.4) this.nextTime = t + 0.06;
    // the tempo breathes with the match: faster puck / closer score / less time => faster band
    const stepDur = 60 / tempoFor(scene.bpm, this.intensity) / 4;
    this.delay.delayTime.setTargetAtTime(stepDur * 3, t, 0.1);
    while (this.nextTime < t + LOOKAHEAD) {
      this.scheduleStep(this.step, this.bar, this.nextTime, stepDur, lv);
      this.nextTime += stepDur;
      if (++this.step >= STEPS) { this.step = 0; this.bar++; }
    }
  }

  scheduleStep(step, bar, t, dur, lv) {
    if (step === 0) this.activeMood = this.mood;          // harmony changes only on a bar line
    const mood = this.activeMood || this.mood;
    const prog = PROGRESSIONS[mood] || PROGRESSIONS.neutral;
    const ch = prog[bar % 4];
    const defeat = this.sceneName === 'defeat';
    const gallop = lv.drive > 0.3;
    const fillBar = bar % 4 === 3;

    /* synth pad: one chord per bar */
    if (step === 0 && lv.pad > 0.01) this.padChord(ch, t, dur * STEPS);

    /* bar-line events: crash on the first bar of the loop, or after a goal */
    if (step === 0 && (this.pendingCrash || (bar % 4 === 0 && lv.snare > 0.3))) {
      this.crash(t, this.pendingCrash ? 1 : 0.7);
      if (this.pendingCrash && lv.rhythm > 0.2) this.gtrChord(ch, t, dur * 6, { open: true, vel: 1 });
      this.pendingCrash = false;
    }

    /* kick (+ sidechain duck on the synth layers) */
    const kickSteps = gallop ? KICK_DOUBLE : this.intensity >= 0.28 ? KICK_FLOOR : KICK_SPARSE;
    if (!defeat && lv.kick > 0.05 && kickSteps.includes(step)) {
      this.kickDrum(t, step % 4 === 0 ? 1 : 0.7);
      if (step % 4 === 0) { const dg = this.duck.gain; dg.cancelScheduledValues(t); dg.setValueAtTime(0.55, t); dg.linearRampToValueAtTime(1, t + dur * 3); }
    }

    /* hats */
    if (!defeat && lv.hat > 0.05) {
      const off = step % 4 === 2;
      const sixteenth = lv.snare > 0.3 && step % 2 === 1;
      if (off || sixteenth) this.hatTick(t, off ? 1 : 0.45, off && step === 14 && gallop);
    }

    /* snare backbeat; every 4th bar a tom + snare fill rolls into the next loop when it is hot */
    if (!defeat && lv.snare > 0.05) {
      if (fillBar && lv.snare > 0.3 && step >= 12) {
        const toms = [200, 160, 125, 95];
        if (step === 12) this.snare(t, 0.9);
        else this.tom(t, toms[step - 12], 0.9);
      } else if (step === 4 || step === 12) this.snare(t, 1);
      else if (gallop && step === 15) this.snare(t, 0.35);
    }

    /* bass guitar: rolling 8ths, 16ths in the gallop */
    if (!defeat && lv.bass > 0.05) {
      const eighth = step % 2 === 0;
      const sixteenth = gallop && !eighth;
      if (eighth || sixteenth) this.bassNote(midiToHz(ch.root + ((step === 6 || step === 14) ? 12 : 0)), t, dur * (sixteenth ? 0.8 : 1.7), lv.drive);
    }

    /* rhythm guitars: palm-muted chug + open power chords; a gallop under the double kick when it is hot */
    if (lv.rhythm > 0.05) {
      if (defeat) {
        if (step === 0) this.gtrChord(ch, t, dur * 15, { open: true, vel: 0.8 });
      } else if (gallop) {
        const openHit = step === 0 || step === 8 || (fillBar && step === 12);
        if (openHit) this.gtrChord(ch, t, dur * 2, { open: true, vel: 1 });
        else if (GALLOP.includes(step)) this.gtrChord(ch, t, dur * 0.85, { open: false, vel: 0.75 });
      } else {
        const openHit = step === 0 || step === 10;
        if (openHit) this.gtrChord(ch, t, dur * (step === 0 ? 4 : 3), { open: true, vel: 0.95 });
        else if (step % 2 === 0) this.gtrChord(ch, t, dur * 1.1, { open: false, vel: 0.7 });
      }
    }

    /* synth arp: the electric layer, tucked behind the guitars */
    if (!defeat && lv.arp > 0.05 && (lv.snare > 0.3 || step % 2 === 0)) {
      const seq = [0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1, 2, 3];
      const i = seq[step];
      this.arpNote(midiToHz(ch.root + 24 + ch.tones[i % 3] + 12 * Math.floor(i / 3)), t, dur * 1.4);
    }

    /* lead guitar: the motif for the current mood; octave + fifth stacked on top when it is really hot */
    if (lv.lead > 0.05) {
      const motif = (LEAD_MOTIFS[mood] || LEAD_MOTIFS.neutral)[bar % 4];
      for (const [s, note, len, flag] of motif) {
        if (s !== step) continue;
        const f = midiToHz(note); const d = dur * len;
        this.leadGuitar(f, t, d, flag, 1, this.gtr.lead);
        if (gallop) this.leadGuitar(f * 2, t, d, flag, 0.5, this.gtr.lead);
        if (lv.drive > 0.7) this.leadGuitar(f * 1.5, t, d, flag, 0.45, this.gtr.lead);
      }
    }

    /* the band answers collisions on the beat */
    if (this.accents.length) this.playAccents(ch, t, dur, lv);

    /* tension pulse for the closing seconds */
    if (this.danger && (step === 0 || step === 3) && this.sceneName === 'match') this.heartbeat(t, step === 0 ? 1 : 0.7);
  }

  playAccents(ch, t, dur, lv) {
    const now = performance.now();
    const list = this.accents.splice(0).filter((a) => now - a.at < 450);
    let paddle = -1; let wall = -1;
    for (const a of list) { if (a.kind === 'p') paddle = Math.max(paddle, a.power); else wall = Math.max(wall, a.power); }
    if (lv.rhythm < 0.25) return;
    if (paddle >= 0) {
      this.gtrChord(ch, t, dur * 2.5, { open: true, vel: 0.6 + 0.4 * paddle });
      if (paddle > 0.55) this.tom(t, paddle > 0.8 ? 210 : 150, paddle);
      if (paddle > 0.85) this.crash(t, 0.5);
    } else if (wall >= 0) {
      this.gtrChord(ch, t, dur * 0.9, { open: false, vel: 0.5 + 0.4 * wall });
    }
  }

  /* ───────────────────────── instruments ───────────────────────── */

  /** Soft-clipping curve for the guitar amps. */
  makeDistCurve(k, bias = 0.08) {
    const n = 2048; const curve = new Float32Array(n);
    const off = Math.tanh(k * bias);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(k * (x + bias)) - off; }
    return curve;
  }

  /**
   * One guitar amp: pre-gain (heat-controlled) -> high-pass -> mid shape -> distortion -> "cabinet" low-pass -> pan.
   * Everything a guitar plays goes through one of these, which is what makes it sound like an amp and not a synth.
   */
  makeAmp({ hp = 90, lp = 5200, k = 10, mid = [2200, 3], pan = 0, to }) {
    const c = this.ctx;
    const input = c.createGain();
    const hpf = c.createBiquadFilter(); hpf.type = 'highpass'; hpf.frequency.value = hp;
    const pk = c.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = mid[0]; pk.gain.value = mid[1]; pk.Q.value = 0.9;
    const shaper = c.createWaveShaper(); shaper.curve = this.makeDistCurve(k); shaper.oversample = '4x';
    const cab = c.createBiquadFilter(); cab.type = 'lowpass'; cab.frequency.value = lp; cab.Q.value = 0.8;
    const notch = c.createBiquadFilter(); notch.type = 'peaking'; notch.frequency.value = 6500; notch.gain.value = -6; notch.Q.value = 1.2;
    const out = c.createGain(); out.gain.value = 0.9;
    input.connect(hpf).connect(pk).connect(shaper).connect(cab).connect(notch).connect(out);
    let end = out;
    if (pan && c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = pan; out.connect(p); end = p; }
    if (to) end.connect(to);
    return { input, out: end };
  }

  buildGuitars() {
    const c = this.ctx;
    this.gtrInputs = [];
    const track = (amp) => { this.gtrInputs.push(amp.input); return amp; };
    // two rhythm guitars panned hard left / right, each with a muted (dark) and an open (bright) channel
    this.gtr = { L: {}, R: {} };
    for (const [side, pan] of [['L', -0.85], ['R', 0.85]]) {
      this.gtr[side].open = track(this.makeAmp({ hp: 90, lp: 5200, k: 14, mid: [2400, 3], pan, to: this.layers.rhythm }));
      this.gtr[side].mute = track(this.makeAmp({ hp: 110, lp: 2700, k: 18, mid: [900, 2], pan, to: this.layers.rhythm }));
    }
    // the lead: tighter, brighter, upper mids pushed so it cuts through ("sharp"), with delay + reverb
    this.gtr.lead = track(this.makeAmp({ hp: 260, lp: 6800, k: 7, mid: [2600, 6], to: this.layers.lead }));
    const dl = c.createGain(); dl.gain.value = 0.32; this.gtr.lead.out.connect(dl).connect(this.delayIn);
    const rv = c.createGain(); rv.gain.value = 0.3; this.gtr.lead.out.connect(rv).connect(this.reverbIn);
    // a separate lead amp for one-shot SFX (goal squeals, dive-bombs, countdown riser) so they play even when the lead layer is silent
    this.gtr.sfx = this.makeAmp({ hp: 260, lp: 6800, k: 7, mid: [2600, 6], to: this.sfxBus });
    const sv = c.createGain(); sv.gain.value = 0.3; this.gtr.sfx.out.connect(sv).connect(this.sfxVerb);
  }

  /** A power chord (root + fifth + octave) on both rhythm guitars, slightly different tunings and timing so they sound like two players. */
  gtrChord(ch, t, dur, { open = false, vel = 1 } = {}) {
    const c = this.ctx;
    const freqs = [midiToHz(ch.root), midiToHz(ch.root + 7), midiToHz(ch.root + 12)];
    for (const side of ['L', 'R']) {
      const amp = this.gtr[side][open ? 'open' : 'mute'];
      const at = t + (side === 'R' ? rand(0.004, 0.011) : rand(0, 0.004));       // humanise
      const det = (side === 'L' ? -7 : 7) + rand(-3, 3);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(0.3 * vel, at + 0.004);
      if (open) { g.gain.setValueAtTime(0.24 * vel, at + dur * 0.7); g.gain.linearRampToValueAtTime(0.0001, at + dur + 0.05); }
      else g.gain.exponentialRampToValueAtTime(0.0001, at + Math.max(0.05, dur * 0.95));     // palm mute: instant decay = chug
      for (const f of freqs) {
        const o = this.osc('sawtooth', f, at, dur + 0.1); o.detune.value = det;
        o.connect(g);
      }
      g.connect(amp.input);
    }
  }

  /**
   * Lead guitar note: pitch scoop / bend into the note, delayed vibrato on held notes, pick attack noise.
   * @param {string} [flag] 'v' vibrato, 'b' bend up into the note
   */
  leadGuitar(f, t, dur, flag, vel, amp) {
    const c = this.ctx;
    const from = Math.pow(2, -(flag === 'b' ? 2 : 0.6) / 12);
    const glide = flag === 'b' ? 0.09 : 0.03;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.32 * vel, t + 0.006);
    g.gain.setValueAtTime(0.27 * vel, t + Math.max(0.02, dur * 0.8));
    g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.07);
    const vibrato = flag === 'v' || dur > 0.4;
    let vib = null;
    if (vibrato) {
      vib = this.osc('sine', 5.6, t, dur + 0.2);
      const vg = c.createGain(); vg.gain.setValueAtTime(0, t); vg.gain.setValueAtTime(0, t + Math.min(0.12, dur * 0.4)); vg.gain.linearRampToValueAtTime(26, t + Math.min(0.3, dur * 0.8));   // cents
      vib.connect(vg); vib.vg = vg;
    }
    for (const det of [-5, 5]) {
      const o = this.osc('sawtooth', f * from, t, dur + 0.15); o.detune.value = det;
      o.frequency.setValueAtTime(f * from, t); o.frequency.exponentialRampToValueAtTime(f, t + glide);
      if (vib) vib.vg.connect(o.detune);
      o.connect(g);
    }
    g.connect(amp.input);
    // pick click
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3000;
    const kg = c.createGain(); this.env(kg.gain, t, 0.12 * vel, 0.001, 0.012);
    this.noiseSrc(t, 0.02).connect(hp).connect(kg).connect(amp.input);
  }

  toLayer(node, layer, { verb = 0, delay = 0 } = {}) {
    node.connect(this.layers[layer]);
    if (verb) { const g = this.ctx.createGain(); g.gain.value = verb; node.connect(g).connect(this.reverbIn); }
    if (delay) { const g = this.ctx.createGain(); g.gain.value = delay; node.connect(g).connect(this.delayIn); }
  }

  padChord(ch, t, dur) {
    const c = this.ctx;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.7;
    lp.frequency.setValueAtTime(500, t); lp.frequency.linearRampToValueAtTime(1100 + this.intensity * 1800, t + dur * 0.5);
    lp.frequency.linearRampToValueAtTime(600, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.32, t + 0.45); g.gain.setValueAtTime(0.32, t + dur - 0.5); g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.5);
    const notes = ch.tones.map((x) => ch.root + 24 + x).concat([ch.root + 12]);
    for (const m of notes) for (const det of [-8, 8]) {
      const o = this.osc('sawtooth', midiToHz(m), t, dur + 0.6); o.detune.value = det; o.connect(lp);
    }
    lp.connect(g); this.toLayer(g, 'pad', { verb: 0.55 });
  }

  kickDrum(t, vel = 1) {
    const c = this.ctx;
    const o = this.osc('sine', 150, t, 0.3); o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    const g = c.createGain(); this.env(g.gain, t, vel, 0.002, 0.22); o.connect(g);
    const click = c.createGain(); this.env(click.gain, t, 0.3 * vel, 0.001, 0.015);
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2200;
    this.noiseSrc(t, 0.02).connect(hp).connect(click);
    const m = c.createGain(); g.connect(m); click.connect(m);
    this.toLayer(m, 'kick');
  }

  snare(t, vel = 1) {
    const c = this.ctx;
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1400;
    const ng = c.createGain(); this.env(ng.gain, t, 0.7 * vel, 0.001, 0.17);
    this.noiseSrc(t, 0.2).connect(hp).connect(ng);
    const o = this.osc('triangle', 200, t, 0.15); o.frequency.exponentialRampToValueAtTime(130, t + 0.08);
    const og = c.createGain(); this.env(og.gain, t, 0.5 * vel, 0.001, 0.1); o.connect(og);
    const m = c.createGain(); ng.connect(m); og.connect(m);
    this.toLayer(m, 'snare', { verb: 0.25 });
  }

  tom(t, f, vel = 1) {
    const c = this.ctx;
    const o = this.osc('sine', f, t, 0.3); o.frequency.exponentialRampToValueAtTime(f * 0.55, t + 0.2);
    const g = c.createGain(); this.env(g.gain, t, 0.8 * vel, 0.002, 0.25); o.connect(g);
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1800;
    const kg = c.createGain(); this.env(kg.gain, t, 0.2 * vel, 0.001, 0.02);
    this.noiseSrc(t, 0.03).connect(hp).connect(kg);
    const m = c.createGain(); g.connect(m); kg.connect(m);
    this.toLayer(m, 'snare', { verb: 0.2 });
  }

  hatTick(t, vel = 1, open = false) {
    const c = this.ctx; const d = open ? 0.12 : 0.035;
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7500;
    const g = c.createGain(); this.env(g.gain, t, 0.3 * vel, 0.001, d);
    this.noiseSrc(t, d).connect(hp).connect(g); this.toLayer(g, 'hat');
  }

  crash(t, vel = 1) {
    const c = this.ctx;
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 4500;
    const g = c.createGain(); this.env(g.gain, t, 0.3 * vel, 0.003, 1.5);
    this.noiseSrc(t, 1.6).connect(hp).connect(g);
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 8200; bp.Q.value = 1.5;
    const sg = c.createGain(); this.env(sg.gain, t, 0.18 * vel, 0.003, 1.1);
    this.noiseSrc(t, 1.2).connect(bp).connect(sg);
    const m = c.createGain(); g.connect(m); sg.connect(m);
    this.toLayer(m, 'snare', { verb: 0.5 });
  }

  bassNote(f, t, dur, drive = 0) {
    const c = this.ctx;
    const o = this.osc('sawtooth', f, t, dur); const sub = this.osc('sine', f, t, dur);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 4 + drive * 4;
    lp.frequency.setValueAtTime(260 + drive * 500, t); lp.frequency.exponentialRampToValueAtTime(900 + drive * 1300, t + dur * 0.25); lp.frequency.exponentialRampToValueAtTime(200, t + dur);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.5, t + 0.008); g.gain.setValueAtTime(0.5, t + dur * 0.6); g.gain.linearRampToValueAtTime(0.0001, t + dur);
    const sg = c.createGain(); sg.gain.value = 0.7;
    o.connect(lp); lp.connect(g); sub.connect(sg).connect(g); this.toLayer(g, 'bass');
  }

  arpNote(f, t, dur) {
    const c = this.ctx;
    const o = this.osc('square', f, t, dur); const o2 = this.osc('sawtooth', f * 1.003, t, dur);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 3;
    lp.frequency.setValueAtTime(3800, t); lp.frequency.exponentialRampToValueAtTime(500, t + dur);
    const g = c.createGain(); this.env(g.gain, t, 0.5, 0.003, dur);
    const mix = c.createGain(); mix.gain.value = 0.5; o.connect(mix); o2.connect(mix); mix.connect(lp).connect(g);
    this.toLayer(g, 'arp', { verb: 0.25, delay: 0.5 });
  }

  heartbeat(t, vel) {
    const o = this.osc('sine', 62, t, 0.3); o.frequency.exponentialRampToValueAtTime(38, t + 0.2);
    const g = this.ctx.createGain(); this.env(g.gain, t, 0.8 * vel, 0.005, 0.22); o.connect(g);
    g.connect(this.musicMix);       // always audible in tense moments, regardless of the layer ladder
  }

  destroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.onKey) window.removeEventListener('keydown', this.onKey);
    if (this.offSettings) this.offSettings();
  }
}

/** One engine per Phaser game, shared by every scene. */
export function getAudio(scene) {
  const game = scene.game;
  if (!game.__neonAudio) game.__neonAudio = new NeonAudio(scene.sound);
  return game.__neonAudio;
}

export default NeonAudio;
