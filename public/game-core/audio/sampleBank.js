import * as V from './voices.js';
import { PROGRESSIONS, neededSamples } from './musicTheory.js';

/** Power tiers used for the collision sounds (puck speed / 700 mapped to the nearest tier). */
export const TIER_POWER = Object.freeze([0.3, 0.62, 0.95]);
export const tierFor = (power) => (power < 0.45 ? 0 : power < 0.78 ? 1 : 2);

/**
 * All pre-rendered audio. `coreReady` flips once the drums, collision sounds, rhythm guitars, bass and pads
 * exist (enough to play a full match); lead notes and arp notes stream in right after.
 * Rendering happens in OfflineAudioContexts (off the main thread), two jobs at a time, so the UI stays smooth.
 */
export default class SampleBank {
  constructor() {
    this.buffers = new Map();
    this.coreReady = false;
    this.fullReady = false;
    this.started = false;
    this.failed = false;
    this.total = 0;
    this.done = 0;
  }

  get(key) { return this.buffers.get(key) || null; }

  has(key) { return this.buffers.has(key); }

  get progress() { return this.total ? this.done / this.total : 0; }

  /** Start rendering (idempotent). Resolves when everything is done. */
  build() {
    if (this.started) return this.promise;
    this.started = true;
    this.promise = this.run().catch((e) => { this.failed = true; console.warn('[audio] sample bank failed', e); });
    return this.promise;
  }

  async run() {
    if (typeof OfflineAudioContext === 'undefined') { this.failed = true; return; }
    const need = neededSamples();
    const toneOf = new Map();
    for (const prog of Object.values(PROGRESSIONS)) for (const ch of prog) toneOf.set(ch.root, ch.tones);

    const core = [];
    const later = [];
    const add = (list, key, fn) => list.push([key, fn]);

    add(core, 'kick', V.kick); add(core, 'snare', V.snare); add(core, 'tom', V.tom);
    add(core, 'hatC', () => V.hat(false)); add(core, 'hatO', () => V.hat(true));
    add(core, 'crash', V.crash); add(core, 'beat', V.heartbeat);
    add(core, 'goal:for', V.goalFor); add(core, 'goal:against', V.goalAgainst);
    TIER_POWER.forEach((p, tier) => {
      for (const v of [0, 1]) { add(core, `hp:${tier}:${v}`, () => V.hitPaddle(p)); add(core, `hw:${tier}:${v}`, () => V.hitWall(p)); }
      add(core, `zap:${tier}`, () => V.zap(p, 1));
    });
    for (const root of need.roots) {
      for (const side of ['L', 'R']) { add(core, `rg:${root}:${side}:o`, () => V.powerChord(root, side, true)); add(core, `rg:${root}:${side}:m`, () => V.powerChord(root, side, false)); }
      add(core, `pad:${root}`, () => V.padChord(root, toneOf.get(root) || [0, 3, 7]));
    }
    for (const m of need.bass) add(core, `bass:${m}`, () => V.bassNote(m));

    // lead notes: the motif notes first (they play from the first hot moment), then the shred pool
    for (const [m, f] of need.lead) add(later, `lead:${m}:${f}`, () => V.leadNote(m, f));
    for (const m of need.arp) add(later, `arp:${m}`, () => V.arpNote(m));

    this.total = core.length + later.length;
    await this.runJobs(core);
    this.coreReady = true;
    await this.runJobs(later);
    this.fullReady = true;
  }

  async runJobs(jobs, concurrency = 2) {
    let i = 0;
    const worker = async () => {
      while (i < jobs.length) {
        const [key, fn] = jobs[i++];
        try { this.buffers.set(key, await fn()); } catch (e) { console.warn('[audio] render failed', key, e); }
        this.done++;
        await new Promise((r) => setTimeout(r, 0));          // let the page breathe between renders
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  }
}
