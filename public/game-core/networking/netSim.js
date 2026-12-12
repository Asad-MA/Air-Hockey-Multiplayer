/**
 * Network condition simulator (developer mode).
 *
 * Sits between the game and the Colyseus socket (see network.js) and delays / drops messages in BOTH directions, so a
 * match on localhost (2 ms ping) can be played as if it were on 4G, hotel Wi-Fi or another continent.
 * It is a client-side tool: the server is untouched and it works against any deployment. When the simulation is off
 * (the default, and always for normal players) messages go straight through with zero overhead.
 *
 *   rtt         round trip added on top of the real one, ms (half of it is applied in each direction)
 *   jitter      random spread of every message's delay, ms (peak to peak, so +-jitter/2 around the mean)
 *   drop        % of *unreliable* traffic (inputs, snapshots, pings) that never arrives; control messages such as
 *               game_start / Goal / game_over are never dropped, a TCP WebSocket would not lose them either
 *   spikeMs     every `spikeEveryS` seconds the connection stalls for this long and then delivers everything in a burst
 *               (what a Wi-Fi roam or a mobile cell hand-over looks like on a TCP socket)
 *
 * Like TCP, delivery order is preserved: a message is never released before an earlier one in the same direction, so
 * jitter shows up as bursts and stalls, not as re-ordering.
 */

export const UNRELIABLE = Object.freeze(new Set(['input', 'game_state', 'ping', 'pong']));

export const NET_PRESETS = Object.freeze([
  { id: 'off',   label: 'Off',                  enabled: false, rtt: 0,   jitter: 0,   drop: 0,   spikeMs: 0 },
  { id: 'lan',   label: 'LAN 10',               enabled: true,  rtt: 10,  jitter: 2,   drop: 0,   spikeMs: 0 },
  { id: 'good',  label: 'Good 40',              enabled: true,  rtt: 40,  jitter: 6,   drop: 0,   spikeMs: 0 },
  { id: 'avg',   label: 'Average 80',           enabled: true,  rtt: 80,  jitter: 12,  drop: 0,   spikeMs: 0 },
  { id: 'lte',   label: 'Mobile 4G 120',        enabled: true,  rtt: 120, jitter: 40,  drop: 1,   spikeMs: 0 },
  { id: 'far',   label: 'Overseas 220',         enabled: true,  rtt: 220, jitter: 20,  drop: 0,   spikeMs: 0 },
  { id: 'wifi',  label: 'Bad Wi-Fi',            enabled: true,  rtt: 90,  jitter: 90,  drop: 3,   spikeMs: 400 },
  { id: 'awful', label: 'Awful 450',            enabled: true,  rtt: 450, jitter: 160, drop: 8,   spikeMs: 1200 },
  // the connections the game is tuned for (best / average / bad day in the main player region)
  { id: 'reg200', label: 'Regional best 200',    enabled: true,  rtt: 200, jitter: 30,  drop: 0,   spikeMs: 0 },
  { id: 'reg400', label: 'Regional avg 400',     enabled: true,  rtt: 400, jitter: 80,  drop: 0.5, spikeMs: 0 },
  { id: 'bad600', label: 'Bad day 600',          enabled: true,  rtt: 600, jitter: 150, drop: 2,   spikeMs: 600 },
]);

const LIMITS = {
  rtt: [0, 2000, 0], jitter: [0, 1000, 0], drop: [0, 50, 0], spikeMs: [0, 10000, 0], spikeEveryS: [1, 120, 10],
};
const clamp = (v, [lo, hi, d]) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);

export class NetSim {
  /** `now`, `schedule` and `random` are injectable so the behaviour can be tested without real time. */
  constructor({
    now = () => performance.now(),
    schedule = (fn, ms) => setTimeout(fn, ms),
    random = Math.random,
  } = {}) {
    this.now = now;
    this.schedule = schedule;
    this.random = random;
    this.cfg = { enabled: false, rtt: 0, jitter: 0, drop: 0, spikeMs: 0, spikeEveryS: 10 };
    this.lane = { out: { last: 0, pending: 0 }, in: { last: 0, pending: 0 } };
    this.stats = { out: { passed: 0, dropped: 0 }, in: { passed: 0, dropped: 0 }, lastDelay: { out: 0, in: 0 } };
    this.t0 = now();
    this.listeners = new Set();
  }

  /** Change any of the settings; unknown keys are ignored, numbers are clamped to sane limits. */
  configure(partial = {}) {
    const was = this.cfg.enabled;
    if ('enabled' in partial) this.cfg.enabled = !!partial.enabled;
    for (const k of Object.keys(LIMITS)) if (k in partial) this.cfg[k] = clamp(partial[k], LIMITS[k]);
    if (this.cfg.enabled && !was) this.t0 = this.now();   // spikes are counted from the moment the simulation starts
    for (const fn of this.listeners) fn(this.cfg);
    return this.cfg;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  /** True while any condition is actually being applied. */
  get active() {
    const c = this.cfg;
    return c.enabled && (c.rtt > 0 || c.jitter > 0 || c.drop > 0 || c.spikeMs > 0);
  }

  /** Something the game wants to SEND: `fn` performs the real send. */
  out(type, fn) { this._route('out', type, fn); }

  /** Something that ARRIVED from the server: `fn` hands it to the game. */
  in(type, fn) { this._route('in', type, fn); }

  _route(dir, type, fn) {
    const lane = this.lane[dir];
    const st = this.stats[dir];
    // nothing simulated and nothing still in flight: straight through (keeps order when a preset is switched off)
    if (!this.active && lane.pending === 0) { st.passed++; fn(); return; }

    const c = this.cfg;
    if (this.active && UNRELIABLE.has(type) && this.random() * 100 < c.drop) { st.dropped++; return; }

    const now = this.now();
    let release = now;
    if (this.active) {
      release += Math.max(0, c.rtt / 2 + (this.random() * 2 - 1) * (c.jitter / 2));
      if (c.spikeMs > 0) {
        const period = c.spikeEveryS * 1000;
        const phase = (now - this.t0) % period;
        if (phase < c.spikeMs) release = Math.max(release, now - phase + c.spikeMs);   // stalled until the spike ends
      }
    }
    release = Math.max(release, lane.last);   // in-order delivery
    lane.last = release;
    lane.pending++;
    this.stats.lastDelay[dir] = release - now;
    this.schedule(() => {
      lane.pending--;
      st.passed++;
      try { fn(); } catch (e) { console.error('[netSim] delivery failed:', e); }
    }, release - now);
  }
}

/** The one simulator the game uses (network.js routes everything through it, devTools.js controls it). */
export const netSim = new NetSim();
