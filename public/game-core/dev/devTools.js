import { netSim, NET_PRESETS } from '../networking/netSim.js';
import { isDevMode } from './devFlag.js';

/**
 * Developer mode: the "Network lab" panel that floats over a running match.
 *
 *   - presets + sliders for ping, jitter, packet loss and lag spikes (applied to both directions, see netSim.js)
 *   - live numbers: ping, snapshot rate / gaps, input backlog, how far reconciliation had to move things, fps
 *   - "Hitboxes" draws the table, walls and physics circles, "Server ghosts" draws where the server says the puck
 *     and paddles were in the latest snapshot (the gap between ghost and sprite IS the prediction error)
 *
 * It exists only when developer mode is on (`?dev=1`, see devFlag.js) and costs nothing otherwise: every call the game
 * makes (`Dev.stat(...)`) is a no-op while disabled. Press ` (backtick) to collapse / expand the panel.
 */
const SIM_KEY = 'airhockey.dev.net';
const WINDOW_MS = 2000;

const readSaved = () => { try { return JSON.parse(localStorage.getItem(SIM_KEY) || 'null'); } catch (e) { return null; } };
const saveSim = () => { try { localStorage.setItem(SIM_KEY, JSON.stringify(netSim.cfg)); } catch (e) { /* private mode */ } };

const STAT_ROWS = [
  ['Ping (RTT)', 'rtt', (v) => `${v} ms`],
  ['Ping (from acks)', 'rttEst', (v) => `${v.toFixed(0)} ms`],
  ['High-ping tuning', 'blend', (v) => `${Math.round(v * 100)} %`],
  ['Replay / snapshot', 'replay', (v) => `${v} ticks`],
  ['Snapshots / s', 'snapRate', (v) => v.toFixed(0)],
  ['Snapshot gap (max)', 'snapGap', (v) => `${v.toFixed(0)} ms`],
  ['Inputs in flight', 'pending', (v) => `${v} ticks`],
  ['Puck correction', 'corrPuck', (v) => `${v.toFixed(1)} u`],
  ['Opponent correction', 'corrOpp', (v) => `${v.toFixed(1)} u`],
  ['My paddle correction', 'corrMe', (v) => `${v.toFixed(1)} u`],
  ['Pointer -> sprite', 'drawLag', (v) => `${v.toFixed(1)} u`],
  ['Frame rate', 'fps', (v) => `${v.toFixed(0)} fps`],
  ['Tick rate', 'tick', (v) => `${v} Hz`],
  ['Physics version', 'physics', (v) => `v${v}`],
  ['Simulated traffic', 'traffic', (v) => v],
];

const css = `
.ah-dev{position:fixed;top:8px;left:8px;z-index:99999;width:292px;max-height:calc(100vh - 16px);overflow:auto;box-sizing:border-box;
  font:11px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#cfe9ff;background:rgba(7,9,22,.9);border:1px solid rgba(0,229,255,.45);
  border-radius:8px;box-shadow:0 0 18px rgba(0,229,255,.18);padding:8px 10px;user-select:none;-webkit-user-select:none;touch-action:manipulation}
.ah-dev *{box-sizing:border-box}
.ah-dev h4{margin:0 0 6px;font-size:11px;letter-spacing:.14em;color:#00e5ff;display:flex;justify-content:space-between;align-items:center}
.ah-dev h5{margin:8px 0 4px;font-size:10px;letter-spacing:.12em;color:#ff4fd8;font-weight:700}
.ah-dev button{font:inherit;color:#cfe9ff;background:rgba(0,229,255,.08);border:1px solid rgba(0,229,255,.35);border-radius:4px;padding:3px 6px;cursor:pointer}
.ah-dev button:hover{background:rgba(0,229,255,.22)}
.ah-dev button.on{background:#00e5ff;color:#04101a;border-color:#00e5ff;font-weight:700}
.ah-dev .presets{display:flex;flex-wrap:wrap;gap:4px}
.ah-dev .row{display:grid;grid-template-columns:86px 1fr 52px;gap:6px;align-items:center;margin:3px 0}
.ah-dev .row input[type=range]{width:100%;margin:0;accent-color:#00e5ff}
.ah-dev .row output{text-align:right;color:#fff}
.ah-dev .chk{display:flex;gap:6px;align-items:center;margin:3px 0;cursor:pointer}
.ah-dev .stats{display:grid;grid-template-columns:1fr auto;gap:1px 8px}
.ah-dev .stats b{color:#fff;font-weight:600;text-align:right}
.ah-dev .warn{color:#ffb020}
.ah-dev-badge{position:fixed;top:8px;left:8px;z-index:99999;font:700 11px ui-monospace,Menlo,Consolas,monospace;letter-spacing:.14em;color:#04101a;background:#00e5ff;
  border:0;border-radius:5px;padding:5px 8px;cursor:pointer;box-shadow:0 0 12px rgba(0,229,255,.5)}
`;

class DevTools {
  constructor() {
    this.enabled = false;
    this.stats = {};
    this.flags = { hitboxes: false, ghosts: false };
    this.counters = {};
    this.peaks = {};
    this.root = null;
    this.badge = null;
    this.timer = null;
    this.collapsed = false;
    this.windowStart = 0;
    this.keyHandler = null;
  }

  /** Called once by the game scene; creates the panel only if developer mode is on. */
  mount(info = {}) {
    this.enabled = isDevMode();
    if (!this.enabled || this.root || typeof document === 'undefined') return;

    const saved = readSaved();
    if (saved) netSim.configure(saved);          // the last conditions you tested come back after a reload
    this.info = info;
    this.collapsed = window.innerWidth < 640;    // phones: start as a small badge

    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    this.style = style;

    this.root = document.createElement('div');
    this.root.className = 'ah-dev';
    document.body.append(this.root);
    this.badge = document.createElement('button');
    this.badge.className = 'ah-dev-badge';
    this.badge.textContent = 'DEV';
    this.badge.addEventListener('click', () => this.setCollapsed(false));
    document.body.append(this.badge);

    this.keyHandler = (e) => {
      if (e.key !== '`' || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '')) return;
      this.setCollapsed(!this.collapsed);
    };
    window.addEventListener('keydown', this.keyHandler);

    this.build();
    this.setCollapsed(this.collapsed);
    this.windowStart = performance.now();
    this.timer = setInterval(() => this.refresh(), 250);
    this.offSim = netSim.onChange(() => { saveSim(); this.syncControls(); });
  }

  unmount() {
    if (!this.root) return;
    clearInterval(this.timer);
    window.removeEventListener('keydown', this.keyHandler);
    if (this.offSim) this.offSim();
    this.root.remove(); this.badge.remove(); this.style.remove();
    this.root = this.badge = this.style = this.timer = null;
    this.flags.hitboxes = this.flags.ghosts = false;
    // the simulated conditions deliberately stay as they are: they belong to the browser session, not to one scene
  }

  setCollapsed(c) {
    this.collapsed = c;
    if (!this.root) return;
    this.root.style.display = c ? 'none' : '';
    this.badge.style.display = c ? '' : 'none';
  }

  /* ── cheap hooks the game calls every frame / tick; all no-ops while disabled ── */
  stat(name, value) { if (this.enabled) this.stats[name] = value; }
  count(name) { if (this.enabled) this.counters[name] = (this.counters[name] || 0) + 1; }
  peak(name, value) { if (this.enabled && !(this.peaks[name] >= value)) this.peaks[name] = value; }

  /* ── UI ── */
  build() {
    const r = this.root;
    r.innerHTML = '';
    const head = document.createElement('h4');
    head.innerHTML = '<span>DEV &middot; NETWORK LAB</span>';
    const hide = document.createElement('button');
    hide.textContent = 'hide (`)';
    hide.addEventListener('click', () => this.setCollapsed(true));
    head.append(hide);
    r.append(head);

    const mkSection = (t) => { const h = document.createElement('h5'); h.textContent = t; r.append(h); };

    mkSection('SIMULATED CONDITIONS (both directions)');
    const presets = document.createElement('div');
    presets.className = 'presets';
    this.presetBtns = NET_PRESETS.map((p) => {
      const b = document.createElement('button');
      b.textContent = p.label;
      b.addEventListener('click', () => { const { id, label, ...cfg } = p; netSim.configure(cfg); });
      presets.append(b);
      return [p, b];
    });
    r.append(presets);

    this.sliders = {};
    const slider = (key, label, min, max, step, unit) => {
      const row = document.createElement('div'); row.className = 'row';
      const l = document.createElement('span'); l.textContent = label;
      const input = document.createElement('input'); input.type = 'range'; input.min = min; input.max = max; input.step = step;
      const out = document.createElement('output');
      input.addEventListener('input', () => netSim.configure({ enabled: true, [key]: Number(input.value) }));
      row.append(l, input, out); r.append(row);
      this.sliders[key] = { input, out, unit };
    };
    slider('rtt', 'Extra ping', 0, 600, 5, 'ms');
    slider('jitter', 'Jitter', 0, 300, 5, 'ms');
    slider('drop', 'Packet loss', 0, 30, 0.5, '%');
    slider('spikeMs', 'Lag spike', 0, 3000, 50, 'ms');
    slider('spikeEveryS', 'Spike every', 2, 30, 1, 's');

    mkSection('DEBUG DRAWING');
    const chk = (flag, label) => {
      const wrap = document.createElement('label'); wrap.className = 'chk';
      const c = document.createElement('input'); c.type = 'checkbox';
      c.addEventListener('change', () => { this.flags[flag] = c.checked; });
      wrap.append(c, document.createTextNode(label)); r.append(wrap);
    };
    chk('hitboxes', 'Hitboxes (table, walls, physics circles)');
    chk('ghosts', 'Server ghosts (latest snapshot, red)');

    mkSection('LIVE');
    this.statsEl = document.createElement('div'); this.statsEl.className = 'stats'; r.append(this.statsEl);
    this.noteEl = document.createElement('div'); this.noteEl.className = 'warn'; r.append(this.noteEl);
    this.syncControls();
  }

  syncControls() {
    if (!this.root) return;
    const c = netSim.cfg;
    for (const [k, s] of Object.entries(this.sliders)) {
      s.input.value = c[k];
      s.out.textContent = `${c[k]}${s.unit}`;
    }
    for (const [p, b] of this.presetBtns) {
      const same = p.enabled === c.enabled && (!p.enabled || (p.rtt === c.rtt && p.jitter === c.jitter && p.drop === c.drop && p.spikeMs === c.spikeMs));
      b.classList.toggle('on', same);
    }
  }

  refresh() {
    if (!this.root || this.collapsed) return;
    const now = performance.now();
    const secs = Math.max(0.25, (now - this.windowStart) / 1000);
    this.stats.snapRate = (this.counters.snap || 0) / secs;
    this.stats.snapGap = this.peaks.snapGap || 0;
    this.stats.traffic = netSim.active
      ? `out ${netSim.stats.out.passed}/-${netSim.stats.out.dropped}  in ${netSim.stats.in.passed}/-${netSim.stats.in.dropped}`
      : 'passthrough';
    if (now - this.windowStart > WINDOW_MS) { this.counters = {}; this.peaks = {}; this.windowStart = now; }

    const rows = STAT_ROWS.map(([label, key, fmt]) => {
      const v = this.stats[key];
      return `<span>${label}</span><b>${v === undefined || v === null || Number.isNaN(v) ? '-' : fmt(v)}</b>`;
    });
    this.statsEl.innerHTML = rows.join('');
    const c = netSim.cfg;
    this.noteEl.textContent = netSim.active
      ? `Simulating +${c.rtt} ms RTT, ${c.jitter} ms jitter, ${c.drop}% loss${c.spikeMs ? `, ${c.spikeMs} ms spikes every ${c.spikeEveryS}s` : ''} on top of the real network.`
      : 'Simulation off: real network.';
  }
}

const Dev = new DevTools();
export default Dev;
