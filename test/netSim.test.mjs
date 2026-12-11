import test from "node:test";
import assert from "node:assert/strict";
import { NetSim, NET_PRESETS, UNRELIABLE } from "../public/game-core/networking/netSim.js";
import { readDevFlag, setDevMode } from "../public/game-core/dev/devFlag.js";

/** A fake clock + timer queue so the simulator can be tested without waiting. */
function harness(random = () => 0.5) {
  let t = 1000; const q = [];
  const sim = new NetSim({
    now: () => t,
    schedule: (fn, ms) => { q.push({ at: t + ms, fn }); },
    random,
  });
  const advance = (ms) => {
    const end = t + ms;
    for (;;) {
      q.sort((a, b) => a.at - b.at);
      if (!q.length || q[0].at > end) break;
      const e = q.shift(); t = Math.max(t, e.at); e.fn();
    }
    t = end;
  };
  return { sim, advance, now: () => t, queued: () => q.length };
}

test("off by default: messages pass straight through, synchronously", () => {
  const { sim } = harness();
  const got = [];
  sim.out("input", () => got.push("a"));
  sim.in("game_state", () => got.push("b"));
  assert.deepEqual(got, ["a", "b"]);
  assert.equal(sim.active, false);
});

test("applies half of the RTT in each direction", () => {
  const { sim, advance } = harness();
  sim.configure({ enabled: true, rtt: 100 });
  const got = [];
  sim.out("input", () => got.push("out"));
  advance(49); assert.deepEqual(got, []);
  advance(2);  assert.deepEqual(got, ["out"]);
  sim.in("game_state", () => got.push("in"));
  advance(49); assert.equal(got.length, 1);
  advance(2);  assert.deepEqual(got, ["out", "in"]);
});

test("a round trip through both directions takes the configured RTT", () => {
  const { sim, advance, now } = harness();
  sim.configure({ enabled: true, rtt: 160 });
  const t0 = now(); let back = null;
  sim.out("ping", () => sim.in("pong", () => { back = now() - t0; }));
  advance(400);
  assert.ok(back >= 160 && back <= 162, `round trip ${back}`);
});

test("jitter spreads delays but never reorders messages", () => {
  let i = 0; const rolls = [0.0, 1.0, 0.1, 0.9, 0.0, 1.0];
  const { sim, advance } = harness(() => rolls[i++ % rolls.length]);
  sim.configure({ enabled: true, rtt: 60, jitter: 100 });
  const got = [];
  for (let n = 0; n < 6; n++) sim.in("game_state", () => got.push(n));
  advance(1000);
  assert.deepEqual(got, [0, 1, 2, 3, 4, 5]);
});

test("drops only unreliable traffic, never control messages", () => {
  const { sim, advance } = harness(() => 0);   // random()=0 -> always below the drop threshold
  sim.configure({ enabled: true, rtt: 10, drop: 50 });
  const got = [];
  for (const type of ["input", "game_state", "ping", "pong", "game_start", "Goal", "game_over", "reset", "game_paused"]) {
    sim.in(type, () => got.push(type));
  }
  advance(500);
  assert.deepEqual(got, ["game_start", "Goal", "game_over", "reset", "game_paused"]);
  assert.equal(sim.stats.in.dropped, 4);
  assert.ok(["input", "game_state", "ping", "pong"].every((t) => UNRELIABLE.has(t)));
});

test("a lag spike stalls delivery and then releases a burst in order", () => {
  const { sim, advance } = harness();
  sim.configure({ enabled: true, rtt: 0, jitter: 0, spikeMs: 500, spikeEveryS: 5 });
  // sim started at the harness time, so we are at the start of a spike window
  const got = [];
  sim.in("game_state", () => got.push(1));
  advance(100); sim.in("game_state", () => got.push(2));
  advance(300); assert.deepEqual(got, [], "held back during the spike");
  advance(200); assert.deepEqual(got, [1, 2], "released together once the spike is over");
  sim.in("game_state", () => got.push(3));
  advance(1);   assert.deepEqual(got, [1, 2, 3], "normal delivery afterwards");
});

test("switching the simulation off keeps in-flight messages in order", () => {
  const { sim, advance } = harness();
  sim.configure({ enabled: true, rtt: 200 });
  const got = [];
  sim.in("game_state", () => got.push("old"));
  sim.configure({ enabled: false });
  sim.in("game_state", () => got.push("new"));      // must not overtake the one already in flight
  assert.deepEqual(got, []);
  advance(150);
  assert.deepEqual(got, ["old", "new"]);
  sim.in("game_state", () => got.push("direct"));   // lane is empty again: straight through
  assert.equal(got.at(-1), "direct");
});

test("settings are clamped and unknown keys ignored", () => {
  const { sim } = harness();
  sim.configure({ enabled: true, rtt: 99999, jitter: -5, drop: "abc", bogus: 1 });
  assert.equal(sim.cfg.rtt, 2000);
  assert.equal(sim.cfg.jitter, 0);
  assert.equal(sim.cfg.drop, 0);
  assert.equal("bogus" in sim.cfg, false);
});

test("every preset is valid and the 'off' preset really is off", () => {
  const { sim } = harness();
  for (const p of NET_PRESETS) {
    const { id, label, ...cfg } = p;
    sim.configure(cfg);
    assert.equal(sim.active, p.id !== "off", p.id);
    assert.ok(label);
  }
});

test("a message handler that throws does not break later deliveries", () => {
  const { sim, advance } = harness();
  sim.configure({ enabled: true, rtt: 20 });
  const got = [];
  const orig = console.error; console.error = () => {};
  sim.in("game_state", () => { throw new Error("boom"); });
  sim.in("game_state", () => got.push("ok"));
  advance(100);
  console.error = orig;
  assert.deepEqual(got, ["ok"]);
});

/* ───────────── developer-mode flag ───────────── */

const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

test("developer mode is off by default", () => {
  assert.equal(readDevFlag({ storage: memStore(), search: "", override: undefined }), false);
});

test("?dev=1 turns it on and remembers it, ?dev=0 turns it off", () => {
  const storage = memStore();
  assert.equal(readDevFlag({ storage, search: "?dev=1", override: undefined }), true);
  assert.equal(readDevFlag({ storage, search: "", override: undefined }), true, "remembered");
  assert.equal(readDevFlag({ storage, search: "?dev=0", override: undefined }), false);
  assert.equal(readDevFlag({ storage, search: "", override: undefined }), false);
});

test("a deployment can hard-disable developer mode", () => {
  const storage = memStore(); setDevMode(true, storage);
  assert.equal(readDevFlag({ storage, search: "?dev=1", override: false }), false);
});

test("setDevMode writes the flag", () => {
  const storage = memStore();
  setDevMode(true, storage);
  assert.equal(readDevFlag({ storage, search: "", override: undefined }), true);
  setDevMode(false, storage);
  assert.equal(readDevFlag({ storage, search: "", override: undefined }), false);
});
