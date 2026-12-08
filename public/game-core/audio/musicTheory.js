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
  neutral: [
    [[0, 69, 2], [2, 72, 2], [4, 76, 4, 'v'], [8, 74, 2], [10, 72, 2], [12, 69, 4, 'v']],
    [[0, 77, 2], [2, 76, 2], [4, 72, 4, 'v'], [8, 77, 2], [10, 76, 2], [12, 72, 4, 'b']],
    [[0, 72, 2], [2, 76, 2], [4, 79, 4, 'v'], [8, 76, 2], [10, 79, 2], [12, 84, 4, 'b']],
    [[0, 74, 2], [2, 79, 2], [4, 83, 4, 'v'], [8, 81, 2], [10, 79, 2], [12, 74, 4, 'v']],
  ],
  winning: [
    [[0, 79, 3], [4, 84, 3], [8, 83, 2], [10, 79, 2], [12, 76, 4, 'v']],
    [[0, 86, 3], [4, 83, 3], [8, 79, 2], [10, 83, 2], [12, 86, 4, 'b']],
    [[0, 81, 3], [4, 84, 3], [8, 88, 4, 'v'], [12, 84, 4]],
    [[0, 84, 3], [4, 81, 3], [8, 77, 2], [10, 81, 2], [12, 84, 4, 'b']],
  ],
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
