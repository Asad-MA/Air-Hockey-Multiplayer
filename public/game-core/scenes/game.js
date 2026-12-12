import Network from '../networking/network.js';
import GameWorld from '../components/world.js';
import Paddle from '../components/paddle.js';
import Puck from '../components/puck.js';
import { GameInfoOverlay } from '../utils/overlayInfo.js';
import HUD from '../components/hud.js';
import FrameSparks from '../components/frameSparks.js';
import PuckFx from '../components/puckFx.js';
import ElectricAura from '../components/electricAura.js';
import PaddleFx from '../components/paddleFx.js';
import SettingsButton from '../components/settingsButton.js';
import { onSettingsChange, getEffect } from '../utils/settings.js';
import AmbientField from '../components/ambientField.js';
import SparkSystem from '../components/sparkSystem.js';
import TrailLayer from '../components/trailLayer.js';
import { getAudio } from '../audio/neonAudio.js';
import { ensureFxTextures, COLORS, fxEnabled, shakeAllowed } from '../utils/fx.js';
import { fitZoom, visibleRect, textResolution, applyTextResolution } from '../utils/viewport.js';
import { AirHockeyPhysics, PHYSICS_VERSION, TABLE, MOUTH_L, MOUTH_R, paddleBounds, paddleStart } from '../physics/airHockeyPhysics.js';
import Dev from '../dev/devTools.js';
import {
  netTuning, FULL_AT_MS, updateRttEstimate, ackedThisEpoch, oppTarget as coreOppTarget, simTick as coreSimTick,
  replayFromSnapshot, decayOffset, correctionOffset,
} from '../physics/predictionCore.js';
import { drawnPaddle } from '../utils/paddleView.js';
import { createArcadeEngine } from '../physics/arcadeEngine.js';

/**
 * Multiplayer game scene – client-side prediction + server reconciliation.
 *
 *  - The SAME physics module as the server runs here at a fixed 60Hz, so the
 *    puck reacts to your paddle immediately (no waiting for the network).
 *  - Every tick we send one paddle input {seq, x, y} and remember it as "pending".
 *  - The server sends its authoritative state every tick together with `ack`
 *    (last input it applied). We load that state and REPLAY all still-pending
 *    inputs on top of it -> the prediction lands exactly where the server will be.
 *  - Whatever small error remains (opponent prediction, packet loss) is not
 *    snapped: it becomes a visual offset that decays exponentially, so objects
 *    glide to the corrected position instead of jumping.
 *  - Rendering interpolates between the last two sim ticks, so motion is smooth
 *    on 60/120/144Hz displays alike.
 *
 * The server mirrors coordinates, so this client is always the "host" (bottom)
 * in its own simulation and the opponent is the "guest" (top).
 */

// The fixed time step is NOT a constant: the server tells us its tick rate (src/config/gameSettings.js) and we run the same one.
const DEFAULT_TICK_RATE = 60;
const MAX_FRAME = 0.1;              // clamp long frames (tab switch) – never run a death spiral
const MAX_PENDING_S = 3;            // seconds of unacknowledged inputs we keep for replay
// Opponent guess cap, correction smoothing and snap distances are NOT constants any more: they depend on the measured
// ping (physics/predictionCore.js, netTuning). Good connections keep the original values; at 200-450 ms corrections
// glide instead of teleporting. Measured with test/netlab in the server repo.
// My paddle is DRAWN at the pointer (see drawnPaddle()), not at the tick-quantised simulation position: input is sampled
// every frame instead of every tick and there is no interpolation delay, so it follows the hand with no visible lag.
// Collisions still use the simulated paddle; drawnPaddle() keeps the picture honest (never overlaps the puck).
const PADDLE_LEAD_TICKS = 1.5;      // the drawn paddle may run at most this many ticks of travel ahead of the simulated one
const LOCAL_HIT_DEDUPE_MS = 120;
const PING_INTERVAL_MS = 2000;

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

class Game extends Phaser.Scene {
  constructor() {
    super({ key: 'Game' });
    this.logs = { latency: document.querySelector('.latency') };
  }

  /** `{ rejoin }` when we come back to a match that is already running (refresh / connection loss). */
  init(data) {
    this.rejoin = (data && data.rejoin) || null;
  }

  preload() {
    this.players = this.scene.get('PlayerJoinScene').players;
  }

  create() {
    // ---- per-match state (scene instances are reused between matches) ----
    this.setTickRate(DEFAULT_TICK_RATE);         // replaced with the server's tick rate on game_start
    this.sim = this.makeSim();                   // replaced with the server's exact parameters on game_start
    this.bounds = paddleBounds('host');
    this.epoch = -1;
    this.phase = 'loading';                      // loading | countdown | playing | goal | over
    this.acc = 0;
    this.seq = 0;
    this.pending = [];                           // inputs sent but not yet acknowledged
    this.ticksSinceSnap = 0;
    this.oppSnap = { ...paddleStart('guest'), vx: 0, vy: 0 };
    this.epochFirstSeq = 1;              // first input sequence number of the current epoch (see ackedThisEpoch)
    this.rttEst = null;                  // round trip estimated from the input backlog (free, continuous), ms
    this.queuedSnap = null;              // newest snapshot not yet applied: reconciled once per frame
    this.start = paddleStart('host');
    this.localTarget = { ...this.start };        // where the pointer wants my paddle
    this.lastLocalHit = { p: 0, w: 0 };
    this.rtt = 0;
    this.off = { puck: { x: 0, y: 0 }, opp: { x: 0, y: 0 } };   // decaying visual correction
    this.shown = null;                           // last rendered virtual positions
    this.prev = this.capture();

    this.bgImage = this.add.image(0, 0, 'background').setOrigin(0.5).setDepth(-1);   // cover-fitted to the screen by layout()
    ensureFxTextures(this);
    this.audio = getAudio(this);
    this.audio.setScene('match');                // adaptive score; reacts to the situation fed from update()
    this.scoresNow = { you: 0, opp: 0 };
    this.remainingMs = null;

    this.gameFrame = new GameWorld(this);
    this.infoOverlay = new GameInfoOverlay(this);
    this.hud = new HUD(this);

    // ---- sprites (positions come from the simulation) ----
    this.puck = new Puck(this, 0, 0, 'neon-puck', TABLE.PUCK_R);
    this.paddle = new Paddle(this, 0, 0, 'neon-paddle-me', { radius: TABLE.PADDLE_R, interactive: true });
    this.paddle2 = new Paddle(this, 0, 0, 'neon-paddle-opp', { radius: TABLE.PADDLE_R });
    this.renderFrame(0);

    // electric particle theme: arcs + glow on the puck and both paddles, sparks on the table frame
    this.createFx();
    this.settingsButton = new SettingsButton(this);
    Dev.mount({ scene: this });                 // developer mode only: network lab + debug drawing (no-op for players)
    this.debugGfx = null;
    this.lastSnap = null;
    // changing the effects quality in the settings panel rebuilds the particle layers live
    this.offSettings = onSettingsChange((st, changed) => { if (changed.includes('effects')) this.createFx(); });

    // name tags sit on the table's top edge (table space), mine on the left and the opponent's on the right
    this.nameTags = [
      this.renderPlayer(this.players[0], 62, 26, true),
      this.renderPlayer(this.players[1], this.gameFrame.frameWidth - 12, 26, false),
    ];

    // fit the table to the screen (one camera zoom) now, and again whenever the screen changes shape
    this.alive = true;
    this.layout();

    // pointer only sets the target; the fixed tick turns it into motion
    this.input.on('drag', (pointer) => {
      if (this.phase === 'over') return;
      // screen pixel -> table units: the camera knows the zoom and the scroll
      const w = this.cameras.main.getWorldPoint(pointer.x, pointer.y);
      const sf = this.gameFrame.scaleFactor;
      this.localTarget = {
        x: clamp((w.x - this.gameFrame.frameX) / sf, this.bounds.minX, this.bounds.maxX),
        y: clamp((w.y - this.gameFrame.frameY) / sf, this.bounds.minY, this.bounds.maxY),
      };
    });

    this.registerListener();

    this.pingTimer = this.time.addEvent({
      delay: PING_INTERVAL_MS,
      loop: true,
      callback: () => Network.sendMessage('ping', Date.now()),
    });
    Network.sendMessage('ping', Date.now());

    if (this.rejoin) this.applyRejoin(this.rejoin);

    // Tell the server this client is ready: for a fresh match it starts the countdown once both are loaded,
    // for a re-joined match it lets the server resume as soon as both players are back.
    Network.sendMessage('client_loaded', {});

    this.events.once('shutdown', () => {
      if (this.pingTimer) this.pingTimer.remove();
      this.destroyFx();
      if (this.offSettings) this.offSettings();
      this.alive = false;
      if (this.sim) { this.sim.destroy(); this.sim = null; }
      if (this.settingsButton) this.settingsButton.destroy();
      if (this.debugGfx) { this.debugGfx.destroy(); this.debugGfx = null; }
      Dev.unmount();
      this.stopTickers();
    });
  }

  /** (Re)builds every particle / electricity layer from the per-effect settings (an effect that is OFF builds nothing). */
  createFx() {
    this.destroyFx();
    if (!fxEnabled()) return;
    const on = (id) => getEffect(id).on;
    this.ambient = on('board') ? new AmbientField(this) : null;
    this.trails = on('trails') ? new TrailLayer(this, { depth: 1 }) : null;
    this.sparkSystem = on('collision') ? new SparkSystem(this, () => this.bodies()) : null;
    this.aura = new ElectricAura(this, { depth: 2 });
    this.puckFx = new PuckFx(this, this.puck, { aura: this.aura, sparks: this.sparkSystem });
    this.paddleFx = {
      me: new PaddleFx(this, this.paddle, { color: COLORS.cyan, aura: this.aura }),
      opp: new PaddleFx(this, this.paddle2, { color: COLORS.magenta, aura: this.aura }),
    };
    this.frameSparks = on('wallSparks') || on('board') ? new FrameSparks(this) : null;
    if (this.trails) {
      // the puck drags a white-hot comet that cools to magenta; each paddle a ribbon in its own colour cooling to violet
      this.trails.add(this.puck, { head: COLORS.electric, tail: COLORS.magenta, life: 0.34, width: 0.95, refSpeed: 650, hot: true });
      this.trails.add(this.paddle, { head: COLORS.cyan, tail: COLORS.violet, life: 0.24, width: 0.7, refSpeed: 550 });
      this.trails.add(this.paddle2, { head: COLORS.magenta, tail: COLORS.violet, life: 0.24, width: 0.7, refSpeed: 550 });
    }
    this.lastWallHit = {};
    if (this.phase === 'goal') this.puckFx.setActive(false);
  }

  destroyFx() {
    if (this.puckFx) this.puckFx.destroy();
    if (this.paddleFx) { this.paddleFx.me.destroy(); this.paddleFx.opp.destroy(); }
    for (const k of ['aura', 'ambient', 'frameSparks', 'trails', 'sparkSystem']) if (this[k]) this[k].destroy();
    this.puckFx = this.paddleFx = this.aura = this.ambient = this.frameSparks = this.trails = this.sparkSystem = null;
  }

  /** Circles (screen px) the collision sparks bounce off: the puck and both paddles. */
  bodies() {
    return [
      { x: this.puck.x, y: this.puck.y, r: this.puck.displayWidth / 2 * 0.92 },
      { x: this.paddle.x, y: this.paddle.y, r: this.paddle.displayWidth / 2 * 0.95 },
      { x: this.paddle2.x, y: this.paddle2.y, r: this.paddle2.displayWidth / 2 * 0.95 },
    ];
  }

  /**
   * A paddle pressed against a table boundary while moving into it throws sparks, like the puck does.
   * (The centre line is not a wall, so only the real outer walls count.)
   */
  checkPaddleWalls(dt) {
    if (!this.shown || this.phase !== 'playing' || !this.prevShown) return;
    const R = TABLE.PADDLE_R;
    const now = this.time.now;
    for (const [key, side, color] of [['me', 'host', COLORS.cyan], ['opp', 'guest', COLORS.magenta]]) {
      const cur = this.shown[key]; const old = this.prevShown[key];
      const b = paddleBounds(side);
      const vx = (cur.x - old.x) / dt; const vy = (cur.y - old.y) / dt;
      const hits = [];
      if (cur.x - b.minX < 0.8 && vx < -120) hits.push(['L', TABLE.WALL, cur.y, 1, 0]);
      if (b.maxX - cur.x < 0.8 && vx > 120) hits.push(['R', TABLE.W - TABLE.WALL, cur.y, -1, 0]);
      if (side === 'host' && b.maxY - cur.y < 0.8 && vy > 120) hits.push(['B', cur.x, TABLE.H - TABLE.WALL, 0, -1]);
      if (side === 'guest' && cur.y - b.minY < 0.8 && vy < -120) hits.push(['T', cur.x, TABLE.WALL, 0, 1]);
      for (const [wall, x, y, nx, ny] of hits) {
        const id = `${key}${wall}`;
        if (now - (this.lastWallHit[id] || 0) < 160) continue;
        this.lastWallHit[id] = now;
        const speed = Math.hypot(vx, vy);
        const power = clamp(speed / 900, 0.15, 1);
        const p = this.toScreen(x, y);
        if (this.frameSparks) this.frameSparks.hit(x, y, speed * 0.7);
        if (this.sparkSystem) this.sparkSystem.burst(p.x, p.y, { color, power, dirX: nx, dirY: ny, spread: Math.PI * 0.9 });
        this.audio.hitPaddleWall(speed, { pan: clamp(((x / TABLE.W) * 2 - 1) * 0.75, -0.75, 0.75) });
      }
    }
  }

  setScores(you, opp) {
    this.scoresNow = { you, opp };
    this.hud.setScores(you, opp);
  }

  /** Rebuild the scene from the server's description of the running match. */
  applyRejoin(r) {
    this.applyServerSettings(r.physics);
    this.sim = this.makeSim(r.physics && r.physics.cfg);
    this.epoch = r.epoch;
    this.prev = this.capture();
    if (r.scores) this.setScores(r.scores.you, r.scores.opp);
    if (r.remaining != null) { this.remainingMs = r.remaining; this.hud.update(r.remaining); }
    this.phase = 'paused';   // frozen until the server tells us to go on
    this.infoOverlay.show('Reconnected. Syncing with your opponent...', 0);
  }

  /* ───────────────────────── simulation ───────────────────────── */

  /** Positions (virtual units) of everything we draw, taken from the sim. */
  capture() {
    const st = this.sim.getState();
    return {
      puck: { x: st.puck.x, y: st.puck.y },
      me: { x: st.host.x, y: st.host.y },
      opp: { x: st.guest.x, y: st.guest.y },
    };
  }

  /** Opponent paddle target: last server position + capped constant-velocity guess. */
  oppTarget(ticks) {
    return coreOppTarget(this.oppSnap, ticks, this.step, this.oppExtrapMaxTicks);
  }

  /** One deterministic tick – identical order to the server: inputs -> physics. */
  simTick(input, oppTicks) {
    coreSimTick(this.sim, input, this.oppTarget(oppTicks), this.step, this.phase === 'playing');
  }

  fixedTick() {
    this.prev = this.capture();

    const input = { seq: ++this.seq, x: this.localTarget.x, y: this.localTarget.y };
    Network.sendMessage('input', { seq: input.seq, e: this.epoch, x: input.x, y: input.y });
    this.pending.push(input);
    if (this.pending.length > this.maxPending) this.pending.shift();

    this.simTick(input, ++this.ticksSinceSnap);
    Dev.stat('pending', this.pending.length);

    // instant feedback for hits we predicted locally
    const now = performance.now();
    for (const e of this.sim.drainEvents()) {
      this.lastLocalHit[e.k] = now;
      this.playHit(e);
    }
  }

  /** Authoritative state arrived: rewind to it, replay pending inputs, smooth the difference. */
  reconcile(snap) {
    if (snap.e !== this.epoch || this.phase === 'loading' || this.phase === 'over') return;

    // what is currently on screen (for the visual correction below)
    const before = this.shown;
    const predicted = Dev.enabled ? this.capture() : null;     // what the local sim believed just before this snapshot
    this.lastSnap = snap;

    while (this.pending.length && this.pending[0].seq <= snap.ack) this.pending.shift();

    // the inputs still unacknowledged were in flight for one round trip: a free, continuous ping measurement
    if (ackedThisEpoch(snap.ack, this.epochFirstSeq)) this.rttEst = updateRttEstimate(this.rttEst, this.pending.length, this.step);
    this.applyTuning();

    const replay = replayFromSnapshot(this.sim, snap, this.pending, {
      step: this.step, oppMaxTicks: this.oppExtrapMaxTicks, playing: this.phase === 'playing',
    });
    this.oppSnap = replay.oppSnap;
    this.ticksSinceSnap = this.pending.length;

    this.prev = this.capture();        // no interpolation across the correction
    if (before) {
      const now = this.capture();
      this.setOffset('puck', before.puck, now.puck);
      this.setOffset('opp', before.opp, now.opp);
    }
    Dev.stat('rttEst', this.rttEst);
    Dev.stat('blend', Math.max(0, Math.min(1, (this.rttEst - 60) / (FULL_AT_MS - 60))));
    Dev.stat('replay', replay.replayed);
    if (predicted) {                                           // how wrong was the prediction? (developer mode only)
      const now = this.capture();
      const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
      Dev.stat('corrPuck', d(predicted.puck, now.puck));
      Dev.stat('corrOpp', d(predicted.opp, now.opp));
      Dev.stat('corrMe', d(predicted.me, now.me));
    }
  }

  setOffset(key, shown, target) {
    Object.assign(this.off[key], correctionOffset(shown, target, this.tuning.snapDistance[key]));
  }

  /* ───────────────────────── frame loop ───────────────────────── */

  update(time, delta) {
    this.flushSnapshot();
    const dt = Math.min(delta / 1000, MAX_FRAME);
    if (this.phase === 'countdown' || this.phase === 'playing' || this.phase === 'goal') {
      this.acc += dt;
      while (this.acc >= this.step) {
        this.acc -= this.step;
        this.fixedTick();
      }
    }
    const before = this.shown;
    this.renderFrame(dt);
    this.prevShown = before;
    this.checkPaddleWalls(Math.max(dt, 0.001));
    if (Dev.enabled) { Dev.stat('fps', this.game.loop.actualFps); this.drawDebug(); }
    if (this.frameSparks) this.frameSparks.update(delta);
    if (this.trails) this.trails.update(delta);
    if (this.sparkSystem) this.sparkSystem.update(delta);
    const p = this.sim.puck;
    const speed = this.phase === 'playing' ? Math.sqrt(p.vx * p.vx + p.vy * p.vy) : 0;
    if (this.puckFx) { this.puckFx.setSpeed(speed); this.puckFx.update(delta); }
    if (this.paddleFx) { this.paddleFx.me.update(delta); this.paddleFx.opp.update(delta); }
    if (this.aura) this.aura.update(delta);
    // the soundtrack follows the situation: puck speed, score, time left
    if (this.phase === 'playing' || this.phase === 'goal') {
      this.audio.setSituation({
        speed, myScore: this.scoresNow.you, oppScore: this.scoresNow.opp,
        remaining: this.remainingMs == null ? null : this.remainingMs / 1000,
      });
    }
  }

  renderFrame(dt) {
    const cur = this.capture();
    const a = clamp(this.acc / this.step, 0, 1);

    const place = (key, sprite, p, c) => {
      const o = this.off[key];
      decayOffset(o, dt, this.tuning.smoothTau[key], this.tuning.correctionSpeed[key]);
      const x = lerp(p.x, c.x, a) + o.x;
      const y = lerp(p.y, c.y, a) + o.y;
      const s = this.toScreen(x, y);
      sprite.setPosition(s.x, s.y);
      return { x, y };
    };

    const puck = place('puck', this.puck, this.prev.puck, cur.puck);
    const opp = place('opp', this.paddle2, this.prev.opp, cur.opp);

    // my paddle: at the pointer, with no tick quantisation and no interpolation delay (collisions use the simulated paddle)
    const me = this.drawnPaddle(cur.me, puck);
    if (Dev.enabled) Dev.stat('drawLag', Math.hypot(this.localTarget.x - me.x, this.localTarget.y - me.y));
    const m = this.toScreen(me.x, me.y);
    this.paddle.setPosition(m.x, m.y);

    this.shown = { puck, opp, me };
  }

  /** Where my paddle is drawn: at the pointer, kept consistent with the simulation (see utils/paddleView.js). */
  drawnPaddle(simMe, puck) {
    return drawnPaddle(this.localTarget, simMe, puck, this.bounds, {
      maxSpeed: this.sim.cfg.paddleMaxSpeed, step: this.step, leadTicks: PADDLE_LEAD_TICKS,
    });
  }

  /** Developer mode: table, walls, physics circles, and (optionally) the server's latest snapshot as red ghosts. */
  drawDebug() {
    const on = Dev.enabled && (Dev.flags.hitboxes || Dev.flags.ghosts);
    if (!on) { if (this.debugGfx) { this.debugGfx.destroy(); this.debugGfx = null; } return; }
    if (!this.debugGfx) this.debugGfx = this.add.graphics().setDepth(60);
    const g = this.debugGfx;
    const sf = this.gameFrame.scaleFactor;
    const S = (v) => v * sf;
    g.clear();

    if (Dev.flags.hitboxes) {
      const P = (x, y) => this.toScreen(x, y);
      const rect = (x, y, w, h, color) => { const p = P(x, y); g.lineStyle(1, color, 0.9).strokeRect(p.x, p.y, S(w), S(h)); };
      const { W, H, WALL } = TABLE;
      rect(0, 0, W, H, 0x00e5ff);
      rect(WALL, WALL, W - 2 * WALL, H - 2 * WALL, 0x2a7fff);                 // the playfield the puck centre may reach +PUCK_R
      rect(MOUTH_L, 0, MOUTH_R - MOUTH_L, WALL, 0x00ff88);                   // goal mouths
      rect(MOUTH_L, H - WALL, MOUTH_R - MOUTH_L, WALL, 0x00ff88);
      const circle = (o, r, color) => { const p = P(o.x, o.y); g.lineStyle(1.5, color, 1).strokeCircle(p.x, p.y, S(r)); };
      const st = this.sim.getState();
      circle(st.puck, TABLE.PUCK_R, 0xffffff);
      circle(st.host, TABLE.PADDLE_R, 0x00e5ff);
      circle(st.guest, TABLE.PADDLE_R, 0xff4fd8);
      if (this.shown) circle(this.shown.me, TABLE.PADDLE_R, 0xffe14d);        // where my paddle is DRAWN
      const t = P(this.localTarget.x, this.localTarget.y);
      g.fillStyle(0xffe14d, 1).fillCircle(t.x, t.y, 3);                       // the pointer target
    }

    if (Dev.flags.ghosts && this.lastSnap) {
      const s = this.lastSnap;
      const ghost = (o, r) => { const p = this.toScreen(o.x, o.y); g.lineStyle(2, 0xff2a2a, 0.95).strokeCircle(p.x, p.y, S(r)); };
      ghost(s.puck, TABLE.PUCK_R); ghost(s.you, TABLE.PADDLE_R); ghost(s.opp, TABLE.PADDLE_R);
    }
  }

  toScreen(vx, vy) {
    const sf = this.gameFrame.scaleFactor;
    return { x: this.gameFrame.frameX + vx * sf, y: this.gameFrame.frameY + vy * sf };
  }

  /* ───────────────────────── network handlers ───────────────────────── */

  registerListener() {
    // phase-changing messages first apply the snapshot that preceded them, so order is exactly as the server sent it
    const ordered = (fn) => (m) => { this.flushSnapshot(); fn(m); };
    Network.addMessageListener('game_start', ordered((m) => this.onGameStart(m)));
    Network.addMessageListener('game_state', (m) => this.onSnapshot(m));
    Network.addMessageListener('Goal', ordered((m) => this.handleGoal(m)));
    Network.addMessageListener('reset', ordered((m) => this.handleReset(m)));
    Network.addMessageListener('match_timer', (m) => { this.remainingMs = m.remaining; this.hud.update(m.remaining); });
    Network.addMessageListener('pong', (t) => this.onPong(t));
    Network.addMessageListener('game_over', ordered((m) => this.onGameOver(m)));

    // connection handling
    Network.addMessageListener('game_paused', ordered((m) => this.onPaused(m)));
    Network.addMessageListener('game_resumed', ordered((m) => this.onResumed(m)));
    Network.addMessageListener('rejoin', (m) => this.scene.restart({ rejoin: m }));
    Network.addMessageListener('match_cancelled', (m) => this.onCancelled(m));
    Network.addMessageListener('__connection_lost', () => this.onConnectionLost());
    Network.addMessageListener('__reconnecting', ({ attempt }) => this.onReconnecting(attempt));
    Network.addMessageListener('__reconnected', () => this.infoOverlay.show('Reconnected. Syncing...', 0));
    Network.addMessageListener('__reconnect_failed', () => this.onReconnectFailed());
  }

  /* ───────────────────────── pause / reconnect ───────────────────────── */

  stopTickers() {
    if (this.pauseTicker) { this.pauseTicker.remove(false); this.pauseTicker = null; }
    if (this.resumeTicker) { this.resumeTicker.remove(false); this.resumeTicker = null; }
    if (this.resumeTimer) { this.resumeTimer.remove(false); this.resumeTimer = null; }
  }

  /** Opponent lost connection: the server froze the match for both of us. */
  onPaused({ player, graceMs, message }) {
    if (this.phase === 'over') return;
    this.stopTickers();
    this.phase = 'paused';
    this.audio.setPaused(true);
    const until = performance.now() + graceMs;
    const label = () => `${message.split(' - ')[0]}\nWaiting ${Math.max(0, Math.ceil((until - performance.now()) / 1000))}s for them to return...`;
    this.infoOverlay.show(label(), 0);
    this.pauseTicker = this.time.addEvent({ delay: 250, loop: true, callback: () => this.infoOverlay.setText(label()) });
  }

  /** Everybody is back: short countdown, then the match continues exactly where it stopped. */
  onResumed({ epoch, resumeInMs, phase, scores, remaining }) {
    if (this.phase === 'over') return;
    this.stopTickers();
    this.epoch = epoch;
    this.pending.length = 0;
    this.ticksSinceSnap = 0;
    this.off.puck.x = this.off.puck.y = this.off.opp.x = this.off.opp.y = 0;
    if (scores) this.setScores(scores.you, scores.opp);
    if (remaining != null) { this.remainingMs = remaining; this.hud.update(remaining); }
    this.audio.setPaused(false);
    this.phase = 'resuming';          // still frozen; the state snapshot for the new epoch arrives right now

    let left = Math.ceil(resumeInMs / 1000);
    this.infoOverlay.show(`Match resumes in ${left}`, 0);
    this.resumeTicker = this.time.addEvent({
      delay: 1000, loop: true,
      callback: () => { left = Math.max(1, left - 1); this.infoOverlay.setText(`Match resumes in ${left}`); },
    });
    this.resumeTimer = this.time.delayedCall(resumeInMs, () => {
      this.stopTickers();
      this.infoOverlay.hide();
      this.acc = 0;
      this.phase = phase;             // 'playing' or 'goal', as the server had it
    });
  }

  onConnectionLost() {
    if (this.phase === 'over') return;
    this.stopTickers();
    this.phase = 'paused';
    this.audio.setPaused(true);
    this.infoOverlay.show('Connection lost.\nReconnecting...', 0);
  }

  onReconnecting(attempt) {
    if (this.phase === 'over') return;
    this.infoOverlay.show(`Connection lost.\nReconnecting... (attempt ${attempt})`, 0);
  }

  onReconnectFailed() {
    this.infoOverlay.show('Could not reconnect.\nThe match may have been awarded to your opponent.', 0);
    this.time.delayedCall(4000, () => { window.location.href = '/'; });
  }

  onCancelled({ message }) {
    Network.markFinished();
    this.stopTickers();
    this.phase = 'over';
    this.infoOverlay.show(message, 0);
    this.time.delayedCall(3500, () => { window.location.href = '/'; });
  }

  onGameStart({ countdown, epoch, physics }) {
    if (physics && physics.version !== PHYSICS_VERSION) {
      console.error(`Physics version mismatch: server ${physics.version}, client ${PHYSICS_VERSION}. Prediction will diverge – deploy matching builds.`);
    }
    this.stopTickers();
    this.infoOverlay.hide();                                    // a "paused" message may still be up
    this.applyServerSettings(physics);
    this.sim = this.makeSim(physics && physics.cfg);   // exactly the server's parameters
    this.epoch = epoch;
    this.pending.length = 0;
    this.epochFirstSeq = this.seq + 1;
    this.ticksSinceSnap = 0;
    this.oppSnap = { ...paddleStart('guest'), vx: 0, vy: 0 };
    this.prev = this.capture();
    this.phase = 'countdown';
    this.audio.setScene('match');
    this.audio.setIntensity(0.22);
    this.audio.riser(countdown / 1000);

    const steps = Math.round(countdown / 1000);
    for (let i = 0; i < steps; i++) {
      this.time.delayedCall(i * 1000, () => { this.infoOverlay.show(String(steps - i), 900); this.audio.countdownTick(i === steps - 1); });
    }
    this.time.delayedCall(countdown, () => {
      this.infoOverlay.show('Go!', 500);
      this.audio.countdownGo();                   // silent unless gameStartSound is enabled in the server's gameSettings.js
      if (this.phase === 'countdown') this.phase = 'playing';
    });
  }

  onSnapshot(snap) {
    if (Dev.enabled) {
      const t = performance.now();
      if (this.lastSnapAt) Dev.peak('snapGap', t - this.lastSnapAt);
      this.lastSnapAt = t;
      Dev.count('snap');
    }
    // Applied once per frame (flushSnapshot): after a stall a dozen snapshots arrive together and each one would replay
    // the same pending inputs from scratch, which is a visible hitch on a phone at high ping. Only the newest matters.
    this.queuedSnap = snap;

    // Effects for hits we did NOT already predict (e.g. an opponent hit we missed)
    if (snap.hits) {
      const now = performance.now();
      for (const h of snap.hits) {
        if (now - this.lastLocalHit[h.k] > LOCAL_HIT_DEDUPE_MS) this.playHit(h);
      }
    }
  }

  flushSnapshot() {
    const snap = this.queuedSnap;
    if (!snap) return;
    this.queuedSnap = null;
    this.reconcile(snap);
  }

  /** k: 'p' puck vs paddle, 'w' puck vs wall / post. x,y in table units, s = impact speed. */
  playHit({ k, x, y, s }) {
    const p = this.toScreen(x, y);
    const pan = clamp(((x / TABLE.W) * 2 - 1) * 0.75, -0.75, 0.75);
    const power = clamp(s / 700, 0.15, 1);
    if (k === 'p') {
      // which paddle did we hit? colour + pulse follow it (me = cyan, opponent = magenta)
      const cur = this.shown || this.capture();
      const dMe = (cur.me.x - x) ** 2 + (cur.me.y - y) ** 2;
      const dOpp = (cur.opp.x - x) ** 2 + (cur.opp.y - y) ** 2;
      const mine = dMe <= dOpp;
      if (this.paddleFx) this.paddleFx[mine ? 'me' : 'opp'].pulse(power);
      const pad = mine ? cur.me : cur.opp;
      const len = Math.hypot(x - pad.x, y - pad.y) || 1;
      if (this.puckFx) this.puckFx.hit('p', p, s, mine ? COLORS.cyan : COLORS.magenta, { x: (x - pad.x) / len, y: (y - pad.y) / len });
      this.audio.hitPaddle(s, { pan });
      if (power > 0.8 && shakeAllowed()) this.cameras.main.shake(90, 0.0025);
    } else {
      const color = y < TABLE.H / 2 ? COLORS.magenta : COLORS.cyan;   // the side's colour: opponent top, me bottom
      const walls = [x - TABLE.WALL, TABLE.W - TABLE.WALL - x, y - TABLE.WALL, TABLE.H - TABLE.WALL - y];
      const wi = walls.indexOf(Math.min(...walls));
      const wn = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }][wi];      // inward normal of the wall that was hit
      if (this.puckFx) this.puckFx.hit('w', p, s, color, wn);
      if (this.frameSparks) this.frameSparks.hit(x, y, s);          // electricity jumps along the wall that was hit
      this.audio.hitWall(s, { pan });
    }
  }

  handleGoal({ scorer, scores }) {
    this.phase = 'goal';
    this.audio.goal(scorer === 'you');
    this.setScores(scores.you, scores.opp);
    this.infoOverlay.show(scorer === 'you' ? 'Goal!' : 'Goal', 2000);
    if (shakeAllowed()) this.cameras.main.shake(500, 0.005);
    this.tweens.add({ targets: this.puck, alpha: 0, duration: 100, ease: 'Linear' });
    if (this.puckFx) this.puckFx.setActive(false);
    if (this.frameSparks) this.frameSparks.goal(scorer === 'you');   // the player's goals go into the top goal
  }

  handleReset({ epoch, scores }) {
    this.epoch = epoch;
    this.sim.reset();
    this.pending.length = 0;           // inputs from before the reset are void
    this.epochFirstSeq = this.seq + 1; // ping samples are invalid until the server acks an input of this epoch
    this.ticksSinceSnap = 0;
    this.oppSnap = { ...paddleStart('guest'), vx: 0, vy: 0 };
    this.localTarget = { ...this.start };
    this.off.puck.x = this.off.puck.y = this.off.opp.x = this.off.opp.y = 0;
    this.prev = this.capture();
    this.phase = 'playing';
    this.infoOverlay.hide();
    if (scores) this.setScores(scores.you, scores.opp);
    this.tweens.add({ targets: this.puck, alpha: 1, duration: 100, ease: 'Linear' });
    if (this.puckFx) this.puckFx.setActive(true);
  }

  onPong(sentAt) {
    this.rtt = Date.now() - sentAt;
    Dev.stat('rtt', this.rtt);
    if (this.logs.latency) this.logs.latency.textContent = `Ping: ${this.rtt}ms`;
  }

  onGameOver(message) {
    if (this.phase === 'over' && this.gameOverShown) return;   // the server may repeat it for a re-joined client
    this.gameOverShown = true;
    Network.markFinished();
    this.stopTickers();
    this.infoOverlay.hide();
    this.phase = 'over';
    if (this.pingTimer) this.pingTimer.remove();
    // Side-keyed winner (names are not unique); fall back to the name for an older server.
    const mySide = this.players[0] && this.players[0].isHost ? 'host' : 'guest';
    let result;
    if (message.winnerSide !== undefined) result = message.winnerSide === null ? 'draw' : (message.winnerSide === mySide ? 'win' : 'lose');
    else result = message.winner == 'Draw' ? 'draw' : (this.players[0].name == message.winner ? 'win' : 'lose');
    if (this.puckFx) this.puckFx.setActive(false);
    this.audio.setPaused(false);
    this.audio.setScene(result === 'win' ? 'victory' : result === 'lose' ? 'defeat' : 'lobby');
    this.scene.launch('GameOver', {
      result: {
        result, scores: message.scores, goals: message.goals, reason: message.reason, message: message.message,
        entryFee: message.entryFee, reward: message.reward,
      },
    });
  }

  /* ───────────────────────── misc ───────────────────────── */

  /** Name tag: my name is cyan on the left, the opponent's magenta on the right (same colours as their paddles). */
  renderPlayer(player, x, y, mine = true) {
    const color = mine ? COLORS.cyan : COLORS.magenta;
    const hex = `#${color.toString(16).padStart(6, '0')}`;
    return this.add.text(x, y, String(player.name || '').toUpperCase(), {
      fontFamily: 'Tomorrow, Roboto, sans-serif', fontStyle: '700', fontSize: '14px', color: hex, letterSpacing: 2,
      resolution: this.textRes(),
    }).setOrigin(mine ? 0 : 1, 0.5).setDepth(5).setShadow(0, 0, hex, 10, true, true);
  }

  /**
   * A prediction world: the SAME table the server simulates, on Phaser's Arcade Physics. Replacing the sim frees the
   * old Arcade world (its helper zones) so nothing piles up across rejoins / restarts.
   */
  /** The server decides how often the match is simulated; every time-based constant here follows from it. */
  setTickRate(hz) {
    const rate = Number.isFinite(hz) && hz >= 10 && hz <= 1000 ? hz : DEFAULT_TICK_RATE;
    this.tickRate = rate;
    this.step = 1 / rate;
    this.maxPending = Math.ceil(MAX_PENDING_S * rate);
    this.applyTuning();
  }

  /** Re-derive the ping-dependent knobs (opponent guess, correction smoothing, snap distances) from the ping estimate. */
  applyTuning() {
    this.tuning = netTuning(this.rttEst);
    this.oppExtrapMaxTicks = Math.max(1, Math.round(this.tuning.oppExtrapMaxS * this.tickRate));
  }

  /** Tick rate + sound options from the server's settings file (sent with game_start and on re-join). */
  applyServerSettings(physics) {
    if (!physics) return;
    this.setTickRate(physics.tickRate);
    Dev.stat('tick', this.tickRate);
    Dev.stat('physics', physics.version);
    if (physics.audio) this.audio.configure(physics.audio);
  }

  makeSim(cfg) {
    if (this.sim) this.sim.destroy();
    return new AirHockeyPhysics(cfg, createArcadeEngine(this, { width: TABLE.W, height: TABLE.H }));
  }

  /** Text resolution for the current camera zoom (keeps text crisp when the table is zoomed up on big screens). */
  textRes() {
    return textResolution(this.cameras && this.cameras.main ? this.cameras.main.zoom : 1);
  }

  /**
   * Fits the table to the screen. The whole match is drawn in table units, so the ONLY thing that depends on the
   * screen is this: one camera zoom (letterboxed, never cropped) plus a cover-fitted backdrop and the screen-space
   * widgets. Called on create and on every resize / rotation, so nothing is ever stale.
   */
  layout() {
    const cam = this.cameras && this.cameras.main;
    const f = this.gameFrame;
    if (!this.alive || !cam || !f) return;                       // not created yet / already shut down
    if (this.scale.width < 2 || this.scale.height < 2) return;   // minimised / hidden: keep the last layout

    const zoom = fitZoom(this.scale.width, this.scale.height, f.frameWidth, f.frameHeight);
    cam.setSize(this.scale.width, this.scale.height);
    cam.setZoom(zoom);
    cam.centerOn(f.centerX, f.centerY);
    const view = visibleRect(cam, f.centerX, f.centerY);
    this.view = view;

    // backdrop: "cover" the whole visible area without distorting the artwork
    const bg = this.bgImage;
    bg.setPosition(f.centerX, f.centerY);
    bg.setScale(Math.max(view.w / bg.width, view.h / bg.height));

    this.hud.layout(view, zoom);
    this.settingsButton.layout(view, zoom);
    applyTextResolution([this.infoOverlay.text, ...this.nameTags], zoom);
    if (this.settingsButton.panel) this.settingsButton.panel.relayout();
  }

  /** index.js calls this whenever the screen changes shape (window resize, rotation, mobile browser bars). */
  resize() { this.layout(); }
}

export default Game;
