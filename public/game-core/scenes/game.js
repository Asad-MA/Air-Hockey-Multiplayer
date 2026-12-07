import Network from '../networking/network.js';
import GameWorld from '../components/world.js';
import Paddle from '../components/paddle.js';
import Puck from '../components/puck.js';
import { GameInfoOverlay } from '../utils/overlayInfo.js';
import HUD from '../components/hud.js';
import FrameSparks from '../components/frameSparks.js';
import PuckFx from '../components/puckFx.js';
import { ensureFxTextures } from '../utils/fx.js';
import { AirHockeyPhysics, PHYSICS_VERSION, TABLE, paddleBounds, paddleStart } from '../physics/airHockeyPhysics.js';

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

const STEP = 1 / 60;
const MAX_FRAME = 0.1;              // clamp long frames (tab switch) – never run a death spiral
const MAX_PENDING = 180;            // 3s of unacknowledged inputs
const OPP_EXTRAP_MAX_TICKS = 8;     // opponent paddle: constant-velocity guess, capped at ~133ms
const SMOOTH_TAU = { puck: 0.09, opp: 0.06 };      // seconds, decay of visual correction offset
const SNAP_DISTANCE = { puck: 300, opp: 200 };     // beyond this a correction is a teleport, not a glide
// true : draw my paddle exactly at the pointer (lowest latency, but at very fast flicks it can overlap the puck
//        by up to one tick of motion because collisions are resolved on the 60Hz tick).
// false: draw it from the simulation like everything else (never overlaps the puck, +<=1 frame latency).
const DRAW_PADDLE_AT_POINTER = false;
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
    this.sim = new AirHockeyPhysics();           // replaced with the server's exact parameters on game_start
    this.bounds = paddleBounds('host');
    this.epoch = -1;
    this.phase = 'loading';                      // loading | countdown | playing | goal | over
    this.acc = 0;
    this.seq = 0;
    this.pending = [];                           // inputs sent but not yet acknowledged
    this.ticksSinceSnap = 0;
    this.oppSnap = { ...paddleStart('guest'), vx: 0, vy: 0 };
    this.start = paddleStart('host');
    this.localTarget = { ...this.start };        // where the pointer wants my paddle
    this.lastLocalHit = { p: 0, w: 0 };
    this.rtt = 0;
    this.off = { puck: { x: 0, y: 0 }, opp: { x: 0, y: 0 } };   // decaying visual correction
    this.shown = null;                           // last rendered virtual positions
    this.prev = this.capture();

    this.add.image(0, 0, 'background').setOrigin(0).setDisplaySize(this.scale.width, this.scale.height).setDepth(-1);
    this.goalSfx = this.sound.add('glitch', { volume: 0.8 });
    this.bgMusic = this.sound.add('bg-music', { volume: 0.3 });
    this.puckhit = this.sound.add('hit', { volume: 1 });

    this.gameFrame = new GameWorld(this);
    this.infoOverlay = new GameInfoOverlay(this);
    this.hud = new HUD(this);

    // ---- sprites (positions come from the simulation) ----
    this.puck = new Puck(this, 0, 0, 'puck', TABLE.PUCK_R);
    this.paddle = new Paddle(this, 0, 0, 'paddle1', { radius: TABLE.PADDLE_R, interactive: true });
    this.paddle2 = new Paddle(this, 0, 0, 'paddle1', { radius: TABLE.PADDLE_R });
    this.renderFrame(0);

    // particle effects: puck (like the paddle glow) and electric sparks on the table frame
    ensureFxTextures(this);
    this.puckFx = new PuckFx(this, this.puck);
    this.frameSparks = new FrameSparks(this);

    this.renderPlayer(this.players[0], 5, 50);
    this.renderPlayer(this.players[1], this.scale.width - 50, 50);

    // paddle glow
    const paddleCircle = new Phaser.Geom.Circle(0, 0, this.paddle.displayWidth / 2);
    const emitter = this.add.particles(0, 0, 'trail', {
      speed: 30,
      lifespan: 1000,
      frequency: 10,
      scale: { start: 0.2, end: 0 },
      blendMode: 'ADD',
      emitZone: { type: 'edge', source: paddleCircle, quantity: 100, seamless: false }
    });
    emitter.startFollow(this.paddle);
    emitter.setDepth(0);

    // pointer only sets the target; the fixed tick turns it into motion
    this.input.on('drag', (pointer) => {
      if (this.phase === 'over') return;
      const sf = this.gameFrame.scaleFactor;
      this.localTarget = {
        x: clamp((pointer.x - this.gameFrame.frameX) / sf, this.bounds.minX, this.bounds.maxX),
        y: clamp((pointer.y - this.gameFrame.frameY) / sf, this.bounds.minY, this.bounds.maxY),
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
      if (this.puckFx) this.puckFx.destroy();
      if (this.frameSparks) this.frameSparks.destroy();
      this.stopTickers();
      if (this.bgMusic) { this.bgMusic.stop(); this.bgMusic.destroy(); }
    });
  }

  /** Rebuild the scene from the server's description of the running match. */
  applyRejoin(r) {
    this.sim = new AirHockeyPhysics(r.physics && r.physics.cfg);
    this.epoch = r.epoch;
    this.prev = this.capture();
    if (r.scores) this.hud.setScores(r.scores.you, r.scores.opp);
    if (r.remaining != null) this.hud.update(r.remaining);
    this.phase = 'paused';   // frozen until the server tells us to go on
    this.infoOverlay.show('Reconnected. Syncing with your opponent...', 0);
  }

  /* ───────────────────────── simulation ───────────────────────── */

  /** Positions (virtual units) of everything we draw, taken from the sim. */
  capture() {
    const s = this.sim;
    return {
      puck: { x: s.puck.x, y: s.puck.y },
      me: { x: s.paddles.host.x, y: s.paddles.host.y },
      opp: { x: s.paddles.guest.x, y: s.paddles.guest.y },
    };
  }

  /** Opponent paddle target: last server position + capped constant-velocity guess. */
  oppTarget(ticks) {
    const k = Math.min(ticks, OPP_EXTRAP_MAX_TICKS) * STEP;
    return { x: this.oppSnap.x + this.oppSnap.vx * k, y: this.oppSnap.y + this.oppSnap.vy * k };
  }

  /** One deterministic tick – identical order to the server: inputs -> physics. */
  simTick(input, oppTicks) {
    this.sim.setPaddleTarget('host', input.x, input.y);
    const o = this.oppTarget(oppTicks);
    this.sim.setPaddleTarget('guest', o.x, o.y);
    if (this.phase === 'playing') this.sim.step(STEP);
    else this.sim.stepPaddles(STEP);   // countdown / goal pause
  }

  fixedTick() {
    this.prev = this.capture();

    const input = { seq: ++this.seq, x: this.localTarget.x, y: this.localTarget.y };
    Network.sendMessage('input', { seq: input.seq, e: this.epoch, x: input.x, y: input.y });
    this.pending.push(input);
    if (this.pending.length > MAX_PENDING) this.pending.shift();

    this.simTick(input, ++this.ticksSinceSnap);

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

    while (this.pending.length && this.pending[0].seq <= snap.ack) this.pending.shift();

    this.sim.loadState({ puck: snap.puck, host: snap.you, guest: snap.opp });
    this.oppSnap = { x: snap.opp.x, y: snap.opp.y, vx: snap.opp.vx, vy: snap.opp.vy };
    for (let i = 0; i < this.pending.length; i++) this.simTick(this.pending[i], i + 1);
    this.ticksSinceSnap = this.pending.length;
    this.sim.drainEvents();            // replayed collisions already played (or not) – no duplicate effects

    this.prev = this.capture();        // no interpolation across the correction
    if (before) {
      const now = this.capture();
      this.setOffset('puck', before.puck, now.puck);
      this.setOffset('opp', before.opp, now.opp);
    }
  }

  setOffset(key, shown, target) {
    const dx = shown.x - target.x;
    const dy = shown.y - target.y;
    const far = dx * dx + dy * dy > SNAP_DISTANCE[key] * SNAP_DISTANCE[key];
    this.off[key].x = far ? 0 : dx;
    this.off[key].y = far ? 0 : dy;
  }

  /* ───────────────────────── frame loop ───────────────────────── */

  update(time, delta) {
    const dt = Math.min(delta / 1000, MAX_FRAME);
    if (this.phase === 'countdown' || this.phase === 'playing' || this.phase === 'goal') {
      this.acc += dt;
      while (this.acc >= STEP) {
        this.acc -= STEP;
        this.fixedTick();
      }
    }
    this.renderFrame(dt);
    if (this.frameSparks) this.frameSparks.update(delta);
    if (this.puckFx) {
      const p = this.sim.puck;
      this.puckFx.setSpeed(this.phase === 'playing' ? Math.sqrt(p.vx * p.vx + p.vy * p.vy) : 0);
    }
  }

  renderFrame(dt) {
    const cur = this.capture();
    const a = clamp(this.acc / STEP, 0, 1);

    const place = (key, sprite, p, c) => {
      const o = this.off[key];
      const k = Math.exp(-dt / SMOOTH_TAU[key]);
      o.x *= k; o.y *= k;
      const x = lerp(p.x, c.x, a) + o.x;
      const y = lerp(p.y, c.y, a) + o.y;
      const s = this.toScreen(x, y);
      sprite.setPosition(s.x, s.y);
      return { x, y };
    };

    const puck = place('puck', this.puck, this.prev.puck, cur.puck);
    const opp = place('opp', this.paddle2, this.prev.opp, cur.opp);

    // my paddle: simulation position (consistent with the puck) or the raw pointer target
    const me = DRAW_PADDLE_AT_POINTER
      ? this.localTarget
      : { x: lerp(this.prev.me.x, cur.me.x, a), y: lerp(this.prev.me.y, cur.me.y, a) };
    const m = this.toScreen(me.x, me.y);
    this.paddle.setPosition(m.x, m.y);

    this.shown = { puck, opp, me };
  }

  toScreen(vx, vy) {
    const sf = this.gameFrame.scaleFactor;
    return { x: this.gameFrame.frameX + vx * sf, y: this.gameFrame.frameY + vy * sf };
  }

  /* ───────────────────────── network handlers ───────────────────────── */

  registerListener() {
    Network.addMessageListener('game_start', (m) => this.onGameStart(m));
    Network.addMessageListener('game_state', (m) => this.onSnapshot(m));
    Network.addMessageListener('Goal', (m) => this.handleGoal(m));
    Network.addMessageListener('reset', (m) => this.handleReset(m));
    Network.addMessageListener('match_timer', (m) => this.hud.update(m.remaining));
    Network.addMessageListener('pong', (t) => this.onPong(t));
    Network.addMessageListener('game_over', (m) => this.onGameOver(m));

    // connection handling
    Network.addMessageListener('game_paused', (m) => this.onPaused(m));
    Network.addMessageListener('game_resumed', (m) => this.onResumed(m));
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
    if (scores) this.hud.setScores(scores.you, scores.opp);
    if (remaining != null) this.hud.update(remaining);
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
    this.sim = new AirHockeyPhysics(physics && physics.cfg);   // exactly the server's parameters
    this.epoch = epoch;
    this.pending.length = 0;
    this.ticksSinceSnap = 0;
    this.oppSnap = { ...paddleStart('guest'), vx: 0, vy: 0 };
    this.prev = this.capture();
    this.phase = 'countdown';
    this.bgMusic.play({ loop: true });

    const steps = Math.round(countdown / 1000);
    for (let i = 0; i < steps; i++) {
      this.time.delayedCall(i * 1000, () => this.infoOverlay.show(String(steps - i), 900));
    }
    this.time.delayedCall(countdown, () => {
      this.infoOverlay.show('Go!', 500);
      if (this.phase === 'countdown') this.phase = 'playing';
    });
  }

  onSnapshot(snap) {
    this.reconcile(snap);

    // Effects for hits we did NOT already predict (e.g. an opponent hit we missed)
    if (snap.hits) {
      const now = performance.now();
      for (const h of snap.hits) {
        if (now - this.lastLocalHit[h.k] > LOCAL_HIT_DEDUPE_MS) this.playHit(h);
      }
    }
  }

  /** k: 'p' puck vs paddle, 'w' puck vs wall / post. x,y in table units, s = impact speed. */
  playHit({ k, x, y, s }) {
    this.puckhit.play({ volume: clamp(s / 600, 0.15, 1) });
    const p = this.toScreen(x, y);
    this.puckFx.hit(k, p, s);                 // particle burst + shockwave, like the paddle glow
    if (k === 'w') this.frameSparks.hit(x, y, s);   // electricity jumps along the wall that was hit
  }

  handleGoal({ scorer, scores }) {
    this.phase = 'goal';
    this.bgMusic.setVolume(0.1);
    this.goalSfx.play();
    this.hud.setScores(scores.you, scores.opp);
    this.infoOverlay.show(scorer === 'you' ? 'Goal!' : 'Goal', 2000);
    this.cameras.main.shake(500, 0.005);
    this.tweens.add({ targets: this.puck, alpha: 0, duration: 100, ease: 'Linear' });
    this.puckFx.setActive(false);
    this.frameSparks.goal(scorer === 'you');   // the player's goals go into the top goal
  }

  handleReset({ epoch, scores }) {
    this.epoch = epoch;
    this.sim.reset();
    this.pending.length = 0;           // inputs from before the reset are void
    this.ticksSinceSnap = 0;
    this.oppSnap = { ...paddleStart('guest'), vx: 0, vy: 0 };
    this.localTarget = { ...this.start };
    this.off.puck.x = this.off.puck.y = this.off.opp.x = this.off.opp.y = 0;
    this.prev = this.capture();
    this.phase = 'playing';
    this.infoOverlay.hide();
    if (scores) this.hud.setScores(scores.you, scores.opp);
    this.tweens.add({ targets: this.puck, alpha: 1, duration: 100, ease: 'Linear' });
    this.puckFx.setActive(true);
    this.bgMusic.setVolume(0.3);
  }

  onPong(sentAt) {
    this.rtt = Date.now() - sentAt;
    if (this.logs.latency) this.logs.latency.textContent = `Ping: ${this.rtt}ms`;
  }

  onGameOver(message) {
    if (this.phase === 'over' && this.gameOverShown) return;   // the server may repeat it for a re-joined client
    this.gameOverShown = true;
    Network.markFinished();
    this.stopTickers();
    this.infoOverlay.hide();
    this.phase = 'over';
    this.bgMusic.pause();
    if (this.pingTimer) this.pingTimer.remove();
    // Side-keyed winner (names are not unique); fall back to the name for an older server.
    const mySide = this.players[0] && this.players[0].isHost ? 'host' : 'guest';
    let result;
    if (message.winnerSide !== undefined) result = message.winnerSide === null ? 'draw' : (message.winnerSide === mySide ? 'win' : 'lose');
    else result = message.winner == 'Draw' ? 'draw' : (this.players[0].name == message.winner ? 'win' : 'lose');
    if (this.puckFx) this.puckFx.setActive(false);
    this.scene.launch('GameOver', {
      result: {
        result, scores: message.scores, goals: message.goals, reason: message.reason, message: message.message,
        entryFee: message.entryFee, reward: message.reward,
      },
    });
  }

  /* ───────────────────────── misc ───────────────────────── */

  renderPlayer(player, x, y) {
    this.add.text(x, y, player.name, { fontSize: '16px', fill: '#fff' });
  }

  resize() { }
}

export default Game;
