import {
  midiToHz, layerLevels, computeIntensity, isDanger, moodFor, smoothTo, tempoFor, PROGRESSIONS, LEAD_MOTIFS, SCENES,
  shredRun, shredWindow, arpPitch, ARP_SEQ, SCENE_FADE,
} from './musicTheory.js';
import SampleBank, { tierFor } from './sampleBank.js';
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
const LOOKAHEAD = 0.4;               // seconds scheduled ahead: survives main-thread hiccups without gaps
const TICK_MS = 30;
const CONTROL_MS = 100;              // how often layer gains / filters are updated
/** The score sits well under the effects: this trims the player's music volume so 100% is still a background level. */
const MUSIC_TRIM = 0.5;
const LAYER_GAIN = { pad: 0.42, kick: 0.9, hat: 0.3, snare: 0.75, bass: 0.6, rhythm: 0.6, arp: 0.2, lead: 0.55 };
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
    this.lastControl = 0;
    this.sceneTimer = null;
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
    // Sound options. The server sends the real values with every match (src/config/gameSettings.js in the server repo).
    this.opts = { goalSound: 'glitch-c.wav', gameStartSound: false };
    this.loadingFiles = new Set();
    if (!this.enabled) return;

    this.build();
    this.offSettings = onSettingsChange(() => { this.applyVolumes(); this.listeners.forEach((fn) => fn(this)); });
    this.bank = new SampleBank();
    this.bank.build();                 // renders every drum / guitar / synth sample off the main thread
    this.configure({});                // start fetching the goal sound file right away
    this.startTimer();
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
    this.sceneFade = c.createGain();         // fades the whole score in/out when the scene changes
    this.sfxDuck = c.createGain();           // the score dips under collision / goal sound effects so they always cut through
    this.musicMix.connect(this.heatGain).connect(this.sceneFade).connect(this.sfxDuck).connect(this.musicFilter).connect(this.musicBus).connect(this.master);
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
    this.buildBuses();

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
    this.musicBus.gain.setTargetAtTime(this.prefs.music * MUSIC_TRIM, t, 0.05);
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

  /** An electric zap (pre-rendered, 3 power tiers). `pitch` re-pitches the sample. */
  zap(t, power = 0.6, { pan = 0, pitch = 1, verb = 0.2 } = {}) {
    if (!this.bank.coreReady) return;
    const tier = tierFor(power);
    this.play(`zap:${tier}`, t, { to: this.sfxBus, rate: pitch, gain: 0.6 + 0.4 * power, pan });
    if (verb > 0.15) this.play(`zap:${tier}`, t, { to: this.sfxVerb, rate: pitch, gain: 0.5 });
  }

  /** Puck vs paddle: pre-rendered thud + ping + click + zap, 3 power tiers x 2 variants. */
  hitPaddle(speed = 300, { pan = 0 } = {}) {
    if (!this.canPlay() || !this.bank.coreReady || !this.gate('hp', 28)) return;
    const p = clamp(speed / 700, 0.15, 1);
    this.play(`hp:${tierFor(p)}:${Math.random() < 0.5 ? 0 : 1}`, this.ctx.currentTime, { to: this.sfxBus, pan, gain: 0.8 + 0.2 * p });
    this.duckForSfx(0.7, 0.28);
    this.accent('p', p);          // the band answers on the next 16th
  }

  /** Puck vs wall: a bright electric tick, lighter than a paddle hit. */
  hitWall(speed = 300, { pan = 0 } = {}) {
    if (!this.canPlay() || !this.bank.coreReady || !this.gate('hw', 28)) return;
    const p = clamp(speed / 700, 0.1, 1);
    this.play(`hw:${tierFor(p)}:${Math.random() < 0.5 ? 0 : 1}`, this.ctx.currentTime, { to: this.sfxBus, pan, gain: 0.75 + 0.25 * p });
    this.duckForSfx(0.82, 0.2);
    this.accent('w', p);
  }

  /** Dip the score under a sound effect and let it come back (rate-limited, only ever deepens a dip that is already running). */
  duckForSfx(depth, hold) {
    if (!this.enabled) return;
    const t = this.ctx.currentTime; const p = this.sfxDuck.gain;
    p.cancelScheduledValues(t); p.setValueAtTime(Math.min(p.value, 1), t);
    p.linearRampToValueAtTime(Math.min(p.value, depth), t + 0.015);
    p.linearRampToValueAtTime(1, t + 0.015 + hold);
  }

  /** A paddle hit the boundary (sparks + the same tick, quieter). */
  hitPaddleWall(speed = 300, { pan = 0 } = {}) {
    if (!this.canPlay() || !this.bank.coreReady || !this.gate('hpw', 90)) return;
    const p = clamp(speed / 900, 0.1, 0.8);
    this.play(`hw:${tierFor(p)}:${Math.random() < 0.5 ? 0 : 1}`, this.ctx.currentTime, { to: this.sfxBus, pan, gain: 0.5, rate: 0.85 });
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

  /**
   * Goal: a real goal sound effect, not a musical stinger. Scoring = impact + stadium air-horn + electric zap + crowd cheer;
   * conceding = low buzzer + dropping "womp" + crowd groan. The score just dips underneath it.
   */
  goal(mine) {
    if (!this.canPlay()) return;
    const t = this.ctx.currentTime;
    // The original goal sound: one recorded file (glitch-c.wav at 0.8 volume), the same for both sides.
    const fileKey = this.opts.goalSound !== 'synth' ? `file:${this.opts.goalSound}` : null;
    if (fileKey && this.bank.has(fileKey)) {
      this.play(fileKey, t, { to: this.sfxBus, gain: 0.8 });
      this.duckForSfx(mine ? 0.28 : 0.35, mine ? 1.6 : 1.3);
      if (!mine) this.musicHit('goalAgainst');
      return;
    }
    if (!this.bank.coreReady) return;
    this.play(mine ? 'goal:for' : 'goal:against', t, { to: this.sfxBus, gain: 1 });
    this.play(mine ? 'goal:for' : 'goal:against', t, { to: this.sfxVerb, gain: 0.35 });
    this.duckForSfx(mine ? 0.28 : 0.35, mine ? 1.6 : 1.3);
    if (!mine) this.musicHit('goalAgainst');
  }

  /** Apply the sound options from the server's settings file and fetch the goal sound file if one is named. */
  configure(o = {}) {
    if (typeof o.gameStartSound === 'boolean') this.opts.gameStartSound = o.gameStartSound;
    if (typeof o.goalSound === 'string' && o.goalSound.trim()) this.opts.goalSound = o.goalSound.trim();
    const name = this.opts.goalSound;
    if (name !== 'synth') this.loadSoundFile(name);
  }

  /** Fetch + decode one file from assets/sfx into the sample bank (key `file:<name>`). Plain file names only. */
  async loadSoundFile(name) {
    const key = `file:${name}`;
    if (!this.enabled || !/^[\w.-]+$/.test(name) || this.bank.has(key) || this.loadingFiles.has(key)) return;
    this.loadingFiles.add(key);
    try {
      const res = await fetch(`game-core/assets/sfx/${name}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await this.ctx.decodeAudioData(await res.arrayBuffer());
      this.bank.buffers.set(key, buf);
    } catch (e) {
      console.warn(`[audio] could not load sound "${name}", using the synthesised goal sound`, e);
    } finally {
      this.loadingFiles.delete(key);
    }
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
    if (!this.canPlay() || !this.opts.gameStartSound) return;   // the "GO!" sting is off unless enabled in the settings file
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

  /* ───────────────────────── sample playback ───────────────────────── */

  /**
   * Plays a pre-rendered sample: one BufferSource + one Gain (+ optional panner). `dur` cuts the sound after
   * that many seconds with a short release (used for sustained chords / notes).
   */
  play(key, t, { gain = 1, rate = 1, dur = null, release = 0.05, to = this.musicMix, pan = 0 } = {}) {
    const buf = this.bank.get(key);
    if (!buf) return;
    const c = this.ctx;
    const src = c.createBufferSource(); src.buffer = buf;
    if (rate !== 1) src.playbackRate.value = rate;
    const g = c.createGain(); g.gain.setValueAtTime(gain, t);
    src.connect(g);
    let out = g;
    if (pan && c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = clamp(pan, -1, 1); g.connect(p); out = p; }
    out.connect(to);
    if (dur != null) {
      const end = t + dur;
      g.gain.setValueAtTime(gain, end); g.gain.linearRampToValueAtTime(0.0001, end + release);
      src.start(t); src.stop(end + release + 0.02);
    } else src.start(t);
  }

  /** Persistent buses (built once) so a note is just BufferSource -> Gain -> bus. */
  buildBuses() {
    const c = this.ctx;
    const bus = (layer, { pan = 0, verb = 0, delay = 0 } = {}) => {
      const g = c.createGain();
      let out = g;
      if (pan && c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = pan; g.connect(p); out = p; }
      out.connect(this.layers[layer]);
      if (verb) { const v = c.createGain(); v.gain.value = verb; out.connect(v).connect(this.reverbIn); }
      if (delay) { const d = c.createGain(); d.gain.value = delay; out.connect(d).connect(this.delayIn); }
      return g;
    };
    this.buses = {
      rhythmL: bus('rhythm', { pan: -0.85 }), rhythmR: bus('rhythm', { pan: 0.85 }),
      lead: bus('lead', { verb: 0.3, delay: 0.32 }),
      leadFade: bus('lead', { verb: 0.55, delay: 0.7 }),         // phrase-end notes: long echoes that fade away
      arp: bus('arp', { verb: 0.25, delay: 0.5 }),
      pad: bus('pad', { verb: 0.55 }),
      bass: bus('bass'),
      kick: bus('kick'),
      hat: bus('hat'),
      drum: bus('snare', { verb: 0.25 }),
      crash: bus('snare', { verb: 0.5 }),
    };
  }

  /** A timer that keeps ticking when the tab is busy: a Worker (not throttled by page load), with a plain interval as fallback. */
  startTimer() {
    try {
      const blob = new Blob([`setInterval(function(){postMessage(0)},${TICK_MS})`], { type: 'application/javascript' });
      this.workerUrl = URL.createObjectURL(blob);
      this.worker = new Worker(this.workerUrl);
      this.worker.onmessage = () => this.tick();
      this.worker.onerror = () => { this.stopTimer(); this.timer = setInterval(() => this.tick(), TICK_MS); };
    } catch (e) {
      this.timer = setInterval(() => this.tick(), TICK_MS);
    }
  }

  stopTimer() {
    if (this.worker) { this.worker.terminate(); this.worker = null; }
    if (this.workerUrl) { URL.revokeObjectURL(this.workerUrl); this.workerUrl = null; }
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  /* ───────────────────────── music control ───────────────────────── */

  /**
   * 'lobby' | 'match' | 'victory' | 'defeat' | 'off'. Scenes cross-fade: the old score fades out, the new one
   * fades in over ~1.4 s instead of cutting.
   */
  setScene(name) {
    const target = this.pendingScene || this.sceneName;
    if (name === target) return;
    if (!this.enabled) { this.sceneName = name; return; }
    clearTimeout(this.sceneTimer);
    if (this.sceneName === 'off' || !this.unlocked) { this.applyScene(name); this.fadeTo(1, SCENE_FADE.in); return; }
    this.pendingScene = name;
    this.fadeTo(0, SCENE_FADE.out);
    this.sceneTimer = setTimeout(() => {
      this.pendingScene = null;
      this.applyScene(name);
      if (name !== 'off') this.fadeTo(1, SCENE_FADE.in);
    }, SCENE_FADE.out * 1000);
  }

  applyScene(name) {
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

  fadeTo(v, sec) {
    if (!this.enabled) return;
    const t = this.ctx.currentTime; const p = this.sceneFade.gain;
    p.cancelScheduledValues(t); p.setValueAtTime(p.value, t); p.linearRampToValueAtTime(v, t + sec);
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

  /** After a conceded goal the filter dips and slowly reopens (a short, soft change; the goal sound itself is a sound effect). */
  musicHit(kind) {
    if (!this.enabled || kind !== 'goalAgainst') return;
    const t = this.ctx.currentTime; const f = this.musicFilter.frequency;
    this.filterBusyUntil = t + 2.5; f.cancelScheduledValues(t); f.setValueAtTime(900, t); f.exponentialRampToValueAtTime(18000, t + 2.5);
  }

  /* ───────────────────────── scheduler ───────────────────────── */

  tick() {
    if (!this.enabled) return;
    const now = performance.now(); const dt = (now - this.lastTick) / 1000; this.lastTick = now;
    const c = this.ctx;
    if (c.state !== 'running') return;

    const scene = SCENES[this.sceneName];
    this.intensity = smoothTo(this.intensity, this.targetIntensity, dt, this.paused ? 0.3 : this.targetIntensity > this.intensity ? 0.9 : 1.8);
    const t = c.currentTime;
    const lv = layerLevels(scene ? this.intensity : 0);
    if (this.sceneName === 'defeat') { lv.rhythm = Math.max(lv.rhythm, 0.5); lv.lead = Math.max(lv.lead, 0.45); }   // slow, doomy guitars

    // gains and filters are controlled at 10 Hz (every call adds an automation event, so keep it modest)
    if (now - this.lastControl >= CONTROL_MS) {
      this.lastControl = now;
      const master = scene ? 1 : 0;
      for (const k of Object.keys(this.layers)) this.layers[k].gain.setTargetAtTime(lv[k] * LAYER_GAIN[k] * master, t, 0.15);
      this.heatGain.gain.setTargetAtTime(0.72 + 0.28 * this.intensity, t, 0.3);
      if (!this.paused) {
        const cut = 900 + (scene ? scene.brightness : 0.5) * 17000 * (0.35 + 0.65 * this.intensity);
        if (!this.filterBusyUntil || t > this.filterBusyUntil) this.musicFilter.frequency.setTargetAtTime(Math.min(18000, cut), t, 0.3);
      } else this.musicFilter.frequency.setTargetAtTime(420, t, 0.12);
    }

    if (!scene || this.prefs.muted || !this.bank.coreReady) { this.nextTime = 0; return; }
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
    if (step === 0 && lv.pad > 0.01) this.play(`pad:${ch.root}`, t, { to: this.buses.pad, gain: 1, dur: dur * STEPS, release: 0.5 });

    /* bar-line events: crash on the first bar of the loop, or after a goal */
    if (step === 0 && (this.pendingCrash || (bar % 4 === 0 && lv.snare > 0.3))) {
      this.play('crash', t, { to: this.buses.crash, gain: this.pendingCrash ? 1 : 0.7 });
      if (this.pendingCrash && lv.rhythm > 0.2) this.gtrChord(ch, t, dur * 6, { open: true, vel: 1 });
      this.pendingCrash = false;
    }

    /* kick (+ sidechain duck on the synth layers) */
    const kickSteps = gallop ? KICK_DOUBLE : this.intensity >= 0.28 ? KICK_FLOOR : KICK_SPARSE;
    if (!defeat && lv.kick > 0.05 && kickSteps.includes(step)) {
      this.play('kick', t, { to: this.buses.kick, gain: step % 4 === 0 ? 1 : 0.7 });
      if (step % 4 === 0) { const dg = this.duck.gain; dg.cancelScheduledValues(t); dg.setValueAtTime(0.55, t); dg.linearRampToValueAtTime(1, t + dur * 3); }
    }

    /* hats */
    if (!defeat && lv.hat > 0.05) {
      const off = step % 4 === 2;
      const sixteenth = lv.snare > 0.3 && step % 2 === 1;
      if (off || sixteenth) {
        const open = off && step === 14 && gallop;
        this.play(open ? 'hatO' : 'hatC', t, { to: this.buses.hat, gain: off ? 1 : 0.45 });
      }
    }

    /* snare backbeat; every 4th bar a tom + snare fill rolls into the next loop when it is hot */
    if (!defeat && lv.snare > 0.05) {
      if (fillBar && lv.snare > 0.3 && step >= 12) {
        const toms = [200, 160, 125, 95];
        if (step === 12) this.play('snare', t, { to: this.buses.drum, gain: 0.9 });
        else this.play('tom', t, { to: this.buses.drum, gain: 0.9, rate: toms[step - 12] / 200 });
      } else if (step === 4 || step === 12) this.play('snare', t, { to: this.buses.drum, gain: 1 });
      else if (gallop && step === 15) this.play('snare', t, { to: this.buses.drum, gain: 0.35 });
    }

    /* bass guitar: rolling 8ths, 16ths in the gallop */
    if (!defeat && lv.bass > 0.05) {
      const eighth = step % 2 === 0;
      const sixteenth = gallop && !eighth;
      if (eighth || sixteenth) this.play(`bass:${ch.root + ((step === 6 || step === 14) ? 12 : 0)}`, t, { to: this.buses.bass, gain: sixteenth ? 0.8 : 1, dur: dur * (sixteenth ? 0.8 : 1.7), release: 0.03 });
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
      this.play(`arp:${arpPitch(ch, ARP_SEQ[step])}`, t, { to: this.buses.arp, gain: 1, dur: dur * 1.4, release: 0.03 });
    }

    /* lead guitar: the mood's motif, a high-speed shred run in the second half of hot bars, harmony when blazing */
    if (lv.lead > 0.05) this.scheduleLead(step, bar, t, dur, lv, mood);

    /* the band answers collisions on the beat */
    if (this.accents.length) this.playAccents(ch, t, dur, lv);

    /* tension pulse for the closing seconds */
    if (this.danger && (step === 0 || step === 3) && this.sceneName === 'match') this.play('beat', t, { to: this.musicMix, gain: step === 0 ? 1 : 0.7 });
  }

  scheduleLead(step, bar, t, dur, lv, mood) {
    let win = shredWindow(bar, lv.drive);
    if (this.pendingShred && step === 0) { this.shredNow = bar; this.pendingShred = false; }
    if (this.shredNow === bar) win = win || { start: 8, len: 8 };          // you scored: the next bar's second half shreds
    else if (this.shredNow != null && bar > this.shredNow) this.shredNow = null;

    const motif = (LEAD_MOTIFS[mood] || LEAD_MOTIFS.neutral)[bar % 4];
    const phraseEnd = bar % 4 === 3;
    const last = motif[motif.length - 1];
    for (const [s, note, len, flag] of motif) {
      if (s !== step) continue;
      if (win && s >= win.start) continue;                // the shred replaces the rest of the motif
      const fade = phraseEnd && s === last[0];             // last note of the 4-bar phrase: long release + echoes that fade away
      const d = dur * len * (fade ? 2 : 1);
      this.leadGuitar(note, flag, t, d, len < 2 ? 0.9 : 1, { rate: 1, release: fade ? 0.9 : (len < 2 ? 0.04 : 0.1), bus: fade ? this.buses.leadFade : this.buses.lead });
      const harmony = len >= 2;                               // fast 16ths stay single-voice (keeps the voice count low)
      if (harmony && lv.drive > 0.3) this.leadGuitar(note, flag, t, d, 0.5, { rate: 2, release: fade ? 0.9 : 0.06, bus: this.buses.lead });
      if (harmony && lv.drive > 0.7) this.leadGuitar(note, flag, t, d, 0.45, { rate: 1.5, release: fade ? 0.9 : 0.06, bus: this.buses.lead });
    }

    /* SHRED: 32nd-note run, two notes per 16th step */
    if (win && step >= win.start && step < win.start + win.len) {
      const run = shredRun(mood, bar);
      const k = (step - win.start) * 2;
      const lastStep = step === win.start + win.len - 1;
      for (let j = 0; j < 2; j++) {
        const final = lastStep && j === 1;
        this.leadGuitar(run[k + j], 'n', t + j * dur * 0.5, final ? dur * 3 : dur * 0.46, final ? 1 : 0.85, { rate: 1, release: final ? 0.7 : 0.025, bus: final ? this.buses.leadFade : this.buses.lead });
      }
    }
  }

  playAccents(ch, t, dur, lv) {
    const now = performance.now();
    const list = this.accents.splice(0).filter((a) => now - a.at < 450);
    let paddle = -1; let wall = -1;
    for (const a of list) { if (a.kind === 'p') paddle = Math.max(paddle, a.power); else wall = Math.max(wall, a.power); }
    if (lv.rhythm < 0.25) return;
    if (paddle >= 0) {
      this.gtrChord(ch, t, dur * 2.5, { open: true, vel: 0.6 + 0.4 * paddle });
      if (paddle > 0.55) this.play('tom', t, { to: this.buses.drum, gain: paddle, rate: (paddle > 0.8 ? 210 : 150) / 200 });
      if (paddle > 0.85) this.play('crash', t, { to: this.buses.crash, gain: 0.5 });
    } else if (wall >= 0) {
      this.gtrChord(ch, t, dur * 0.9, { open: false, vel: 0.5 + 0.4 * wall });
    }
  }

  /* ───────────────────────── instruments (sample playback) ───────────────────────── */

  /** Power chord on both rhythm guitars (L and R samples differ in tuning and timing, so they sound like two players). */
  gtrChord(ch, t, dur, { open = false, vel = 1 } = {}) {
    for (const side of ['L', 'R']) {
      this.play(`rg:${ch.root}:${side}:${open ? 'o' : 'm'}`, t, {
        to: side === 'L' ? this.buses.rhythmL : this.buses.rhythmR, gain: 0.9 * vel,
        dur: open ? Math.min(dur, 1.5) : null, release: 0.06,
      });
    }
  }

  /** One lead-guitar note. `rate` 2 / 1.5 reuse the same sample for the octave / fifth harmony. */
  leadGuitar(midi, flag, t, dur, vel, { rate = 1, release = 0.06, bus } = {}) {
    this.play(`lead:${midi}:${flag || 'n'}`, t, { to: bus || this.buses.lead, gain: vel, rate, dur: Math.min(dur, 1.2), release });
  }

  /* ───────────────────────── one-shot guitar amp (SFX only) ───────────────────────── */

  /** Soft-clipping curve for the guitar amp. */
  makeDistCurve(k, bias = 0.08) {
    const n = 2048; const curve = new Float32Array(n);
    const off = Math.tanh(k * bias);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(k * (x + bias)) - off; }
    return curve;
  }

  /**
   * The single live guitar amp, used only by rare one-shots (goal squeals, dive bombs, countdown riser).
   * Everything that plays continuously (rhythm / lead guitars) is pre-rendered in the sample bank instead.
   */
  buildGuitars() {
    const c = this.ctx;
    const input = c.createGain();
    const hpf = c.createBiquadFilter(); hpf.type = 'highpass'; hpf.frequency.value = 260;
    const pk = c.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 2600; pk.gain.value = 6; pk.Q.value = 0.9;
    const shaper = c.createWaveShaper(); shaper.curve = this.makeDistCurve(7); shaper.oversample = '2x';
    const cab = c.createBiquadFilter(); cab.type = 'lowpass'; cab.frequency.value = 6800; cab.Q.value = 0.8;
    const out = c.createGain(); out.gain.value = 0.9;
    input.connect(hpf).connect(pk).connect(shaper).connect(cab).connect(out).connect(this.sfxBus);
    const sv = c.createGain(); sv.gain.value = 0.3; out.connect(sv).connect(this.sfxVerb);
    this.gtr = { sfx: { input, out } };
  }

  destroy() {
    this.stopTimer();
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
