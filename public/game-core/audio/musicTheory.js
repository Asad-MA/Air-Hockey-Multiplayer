/**
 * Pure music + game-situation logic for the adaptive soundtrack (no Web Audio, no DOM) so it can
 * be unit-tested with `node --test`.
 *
 * Key: A minor. Every progression uses the same key, so switching mood at a bar line always sounds
 * intentional instead of like a track change.
 */

export const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Chord = bass root (MIDI) + triad intervals. */
const chord = (root, third, fifth = 7) => ({ root, tones: [0, third, fifth] });
const Am = chord(45, 3), Dm = chord(38, 3), F = chord(41, 4), C = chord(48, 4), G = chord(43, 4), E = chord(40, 4);

export const PROGRESSIONS = Object.freeze({
  neutral: [Am, F, C, G],       // brooding, driving
  winning: [C, G, Am, F],       // same chords, resolved upward: the "I'm on top" lift
  losing: [Am, Dm, F, E],       // E major at the end of the loop = harmonic-minor tension
});

/**
 * Lead-guitar motifs: [step 0-15, MIDI note, length in steps, flags?] per bar of the 4-bar loop.
 * flags: 'v' = vibrato, 'b' = bend up into the note. Neutral = driving riff, winning = soaring high line,
 * losing = chromatic / leading-tone tension (G#, C#, D#).
 */
export const LEAD_MOTIFS = Object.freeze({
  // neutral / winning: fast 16th-note phrases (a note on nearly every step) that land on a held, vibrato / bent
  // "singing" note in the last beat, so the lead keeps its sustained tone but moves at a much quicker pace.
  neutral: [
    [[0, 69, 1], [1, 72, 1], [2, 76, 1], [3, 72, 1], [4, 69, 1], [5, 72, 1], [6, 76, 1], [7, 79, 1], [8, 76, 1], [9, 72, 1], [10, 76, 1], [11, 79, 1], [12, 81, 4, 'v']],
    [[0, 77, 1], [1, 81, 1], [2, 84, 1], [3, 81, 1], [4, 77, 1], [5, 81, 1], [6, 84, 1], [7, 86, 1], [8, 84, 1], [9, 81, 1], [10, 77, 1], [11, 81, 1], [12, 84, 4, 'b']],
    [[0, 72, 1], [1, 76, 1], [2, 79, 1], [3, 76, 1], [4, 72, 1], [5, 76, 1], [6, 79, 1], [7, 84, 1], [8, 83, 1], [9, 79, 1], [10, 76, 1], [11, 79, 1], [12, 84, 4, 'v']],
    [[0, 74, 1], [1, 79, 1], [2, 83, 1], [3, 79, 1], [4, 74, 1], [5, 79, 1], [6, 83, 1], [7, 86, 1], [8, 83, 1], [9, 81, 1], [10, 79, 1], [11, 76, 1], [12, 74, 4, 'v']],
  ],
  winning: [
    [[0, 79, 1], [1, 84, 1], [2, 88, 1], [3, 84, 1], [4, 79, 1], [5, 84, 1], [6, 88, 1], [7, 91, 1], [8, 88, 1], [9, 84, 1], [10, 88, 1], [11, 91, 1], [12, 91, 4, 'v']],
    [[0, 86, 1], [1, 83, 1], [2, 79, 1], [3, 83, 1], [4, 86, 1], [5, 83, 1], [6, 79, 1], [7, 83, 1], [8, 86, 1], [9, 88, 1], [10, 91, 1], [11, 88, 1], [12, 86, 4, 'b']],
    [[0, 81, 1], [1, 84, 1], [2, 88, 1], [3, 84, 1], [4, 81, 1], [5, 84, 1], [6, 88, 1], [7, 91, 1], [8, 88, 1], [9, 84, 1], [10, 81, 1], [11, 84, 1], [12, 88, 4, 'v']],
    [[0, 84, 1], [1, 81, 1], [2, 77, 1], [3, 81, 1], [4, 84, 1], [5, 81, 1], [6, 77, 1], [7, 81, 1], [8, 84, 1], [9, 86, 1], [10, 88, 1], [11, 86, 1], [12, 84, 4, 'b']],
  ],
  // losing stays slow and doomy on purpose
  losing: [
    [[0, 69, 6, 'v'], [8, 68, 2], [10, 69, 2], [12, 72, 4, 'b']],
    [[0, 74, 6, 'v'], [8, 73, 2], [10, 74, 2], [12, 77, 4, 'b']],
    [[0, 77, 6, 'v'], [8, 76, 2], [10, 72, 2], [12, 69, 4]],
    [[0, 68, 4, 'v'], [4, 71, 4], [8, 76, 4, 'b'], [12, 75, 4]],
  ],
});

/** Musical scenes. `base` = intensity floor, `bpm` = tempo. */
export const SCENES = Object.freeze({
  lobby:   { bpm: 100, mood: 'neutral', base: 0.18, brightness: 0.55 },
  match:   { bpm: 126, mood: 'neutral', base: 0.30, brightness: 1 },
  victory: { bpm: 112, mood: 'winning', base: 0.86, brightness: 1 },
  defeat:  { bpm: 72,  mood: 'losing',  base: 0.14, brightness: 0.45 },
});

/**
 * How loud each layer is (0..1) at a given intensity (0..1). Layers stack up as the situation heats up:
 * synth pad -> kick -> hats -> bass -> rhythm guitars -> snare -> synth arp -> lead guitar -> "drive"
 * (double kick, gallop riff, fills, harmonised lead).
 */
export function layerLevels(intensity) {
  const i = clamp(intensity, 0, 1);
  return {
    pad: 1,
    kick: smoothstep(0.12, 0.28, i),
    hat: smoothstep(0.25, 0.4, i),
    bass: smoothstep(0.32, 0.48, i),
    rhythm: smoothstep(0.38, 0.54, i),
    snare: smoothstep(0.5, 0.64, i),
    arp: smoothstep(0.6, 0.72, i),
    lead: smoothstep(0.62, 0.78, i),
    drive: smoothstep(0.82, 0.94, i),
  };
}

/** The score speeds up with the heat of the match: 0.9x the scene tempo when calm, ~1.18x at full heat. */
export function tempoFor(baseBpm, intensity) {
  return baseBpm * (0.9 + 0.28 * clamp(intensity, 0, 1));
}

/** Which side is winning, from the score difference (me - opponent). */
export function moodFor(diff) {
  if (diff >= 2) return 'winning';
  if (diff <= -2) return 'losing';
  return 'neutral';
}

/**
 * The "situation" -> intensity mapping.
 * @param {object} s
 * @param {number} s.speed       puck speed, virtual units / s
 * @param {number} s.myScore
 * @param {number} s.oppScore
 * @param {number|null} s.remaining  seconds left (null = unknown)
 * @param {number} [s.scoreLimit]    goals needed to win (default: none – matches are timed)
 */
export function computeIntensity({ speed = 0, myScore = 0, oppScore = 0, remaining = null, scoreLimit = Infinity }) {
  const action = clamp(speed / 900, 0, 1);
  let v = 0.34 + action * 0.3;
  const diff = Math.abs(myScore - oppScore);
  const best = Math.max(myScore, oppScore);
  if (best >= 2 && diff <= 1) v += 0.1;                         // tight game
  if (best >= scoreLimit - 1) v += 0.14;                        // somebody is on match point
  if (remaining != null && remaining > 0 && remaining <= 30) v += 0.2 * (1 - remaining / 30);   // final 30 seconds
  return clamp(v, 0, 1);
}

/** Frame-rate independent exponential smoothing. */
export function smoothTo(current, target, dtSeconds, tau = 0.8) {
  const k = 1 - Math.exp(-Math.max(0, dtSeconds) / Math.max(1e-3, tau));
  return current + (target - current) * k;
}

/** True when the closing seconds / match point call for the tension pulse. */
export function isDanger({ myScore = 0, oppScore = 0, remaining = null, scoreLimit = Infinity }) {
  const matchPoint = Math.max(myScore, oppScore) >= scoreLimit - 1;
  const closing = remaining != null && remaining > 0 && remaining <= 15;
  return matchPoint || closing;
}

/* ───────────── shredding, arp and sample inventory ───────────── */

/** A harmonic-minor pool for the shred runs: A natural minor + G# (so the E-major tension chord still fits). */
const SHRED_PCS = [0, 2, 3, 5, 7, 8, 10, 11];            // semitones above A
export const SHRED_SCALE = Object.freeze(
  Array.from({ length: 34 }, (_, i) => 60 + i).filter((m) => SHRED_PCS.includes(((m - 57) % 12 + 12) % 12)),
);

const ASC3 = [0, 1, 2, 1, 2, 3, 2, 3, 4, 3, 4, 5, 4, 5, 6, 5];       // classic 3-note-per-string run
const ZIGZAG = [0, 2, 4, 2, 4, 6, 4, 6, 8, 6, 8, 10, 8, 10, 12, 10];   // thirds: pentatonic-like sweeps
const START_NOTE = Object.freeze({ neutral: [69, 72, 67, 71], winning: [72, 76, 74, 79], losing: [81, 79, 77, 76] });

/**
 * A 16-note high-speed run (played as 32nd notes over half a bar). Deterministic per (mood, bar) so it is
 * stable and testable. Neutral: ascending 3-note-per-string runs. Winning: soaring zig-zag sweeps.
 * Losing: the same pattern falling.
 */
export function shredRun(mood, bar, count = 16) {
  const starts = START_NOTE[mood] || START_NOTE.neutral;
  const startMidi = starts[((bar % 4) + 4) % 4];
  let from = SHRED_SCALE.findIndex((m) => m >= startMidi);
  if (from < 0) from = 0;
  const pattern = mood === 'winning' ? ZIGZAG : ASC3;
  const dir = mood === 'losing' ? -1 : 1;
  const out = [];
  for (let i = 0; i < count; i++) {
    let idx = from + dir * pattern[i % pattern.length];
    // reflect at the ends of the pool instead of clipping so the run keeps moving
    const max = SHRED_SCALE.length - 1;
    if (idx > max) idx = max - (idx - max);
    if (idx < 0) idx = -idx;
    out.push(SHRED_SCALE[clamp(idx, 0, max)]);
  }
  return out;
}

/**
 * Where the lead guitar shreds: the second half of bars 2 and 4 once the match warms up (drive > 0.4),
 * the second half of every bar when it is hot (drive > 0.7). Notes are 32nds: two per 16th step.
 */
export function shredWindow(bar, drive) {
  const b = ((bar % 4) + 4) % 4;
  const active = drive > 0.7 || (drive > 0.4 && (b === 1 || b === 3));
  return active ? { start: 8, len: 8 } : null;
}

export const ARP_SEQ = Object.freeze([0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1, 2, 3]);

/** MIDI note of arp step index i over chord ch (two octaves of chord tones). */
export const arpPitch = (ch, i) => ch.root + 24 + ch.tones[i % 3] + 12 * Math.floor(i / 3);

/**
 * Every pitch the scheduler can ask for, so the sample bank renders exactly (and only) those.
 * Harmony voices on the lead reuse the same samples with playbackRate 2 and 1.5.
 */
export function neededSamples() {
  const roots = new Set(); const bass = new Set(); const arp = new Set(); const lead = new Map();
  for (const prog of Object.values(PROGRESSIONS)) {
    for (const ch of prog) {
      roots.add(ch.root); bass.add(ch.root); bass.add(ch.root + 12);
      for (const i of ARP_SEQ) arp.add(arpPitch(ch, i));
    }
  }
  for (const bars of Object.values(LEAD_MOTIFS)) for (const bar of bars) for (const [, note, , flag] of bar) lead.set(`${note}:${flag || 'n'}`, [note, flag || 'n']);
  for (const m of SHRED_SCALE) if (m >= 64 && m <= 93) lead.set(`${m}:n`, [m, 'n']);
  return { roots: [...roots], bass: [...bass], arp: [...arp], lead: [...lead.values()] };
}

/** Fade times (seconds) used when the music changes scene. */
export const SCENE_FADE = Object.freeze({ out: 0.3, in: 1.4 });
