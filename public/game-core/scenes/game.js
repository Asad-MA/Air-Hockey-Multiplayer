import Network from '../networking/network.js';
import GameWorld from '../components/world.js';
import Paddle from '../components/paddle.js';
import Puck from '../components/puck.js';
import { GameInfoOverlay } from '../utils/overlayInfo.js';
import HUD from '../components/hud.js';

/**
 * Multiplayer game scene (server-authoritative).
 *
 *  - The server simulates puck, paddles, goals, score and clock.
 *  - This scene sends only the local paddle target ("input", ~30Hz) and renders:
 *      * local paddle  -> immediately (client-side prediction)
 *      * puck/opponent -> interpolated between server snapshots, rendered a
 *                         small, fixed delay in the past so motion is smooth
 *                         despite network jitter.
 *  - The server always mirrors coordinates so this client is always "bottom".
 */

// Defaults match the server; overwritten by the server's `game_start` config.
const DEFAULT_TABLE = { W: 506, H: 900, WALL: 20, PUCK_R: 18, PADDLE_R: 36 };
const INPUT_INTERVAL_MS = 33;        // max paddle-input send rate (~30Hz)
const INTERP_DELAY_MS = 90;          // render this far behind the newest snapshot
const MAX_EXTRAPOLATION_MS = 100;    // if snapshots run dry, extrapolate at most this long
const SNAPSHOT_BUFFER = 40;
const PING_INTERVAL_MS = 2000;

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

class Game extends Phaser.Scene {
  constructor() {
    super({ key: 'Game' });
    this.logs = { latency: document.querySelector('.latency') };
  }

  preload() {
    this.room = this.scene.get('PlayerJoinScene').gameRoom;
    this.players = this.scene.get('PlayerJoinScene').players;
  }

  create() {
    // ---- per-match state (scene instances are reused between matches) ----
    this.table = { ...DEFAULT_TABLE };
    this.paddleBounds = this.defaultPaddleBounds();
    this.snapshots = [];
    this.clockOffset = null;       // (client Date.now() - server Date.now()), tracked near its minimum
    this.epoch = -1;
    this.phase = 'loading';        // loading | countdown | playing | goal | over
    this.inputSeq = 0;
    this.inputDirty = false;
    this.lastInputSent = 0;
    this.rtt = 0;
    this.localTarget = null;

    this.add.image(0, 0, 'background').setOrigin(0).setDisplaySize(this.scale.width, this.scale.height).setDepth(-1);
    this.goalSfx = this.sound.add('glitch', { volume: 0.8 });
    this.bgMusic = this.sound.add('bg-music', { volume: 0.3 });
    this.puckhit = this.sound.add('hit', { volume: 1 });

    this.gameFrame = new GameWorld(this);
    this.infoOverlay = new GameInfoOverlay(this);
    this.hud = new HUD(this);

    if (!this.anims.exists('impactAnim')) {
      this.anims.create({
        key: 'impactAnim',
        frames: this.anims.generateFrameNumbers('impactEffect', { start: 2, end: 5 }),
        frameRate: 15,
        repeat: 0
      });
    }

    // ---- sprites (render-only; physics lives on the server) ----
    const start = this.toScreen(this.table.W / 2, this.table.H / 2);
    this.puck = new Puck(this, start.x, start.y, 'puck', this.table.PUCK_R);
    const myStart = this.paddleStart();
    const myScreen = this.toScreen(myStart.x, myStart.y);
    this.paddle = new Paddle(this, myScreen.x, myScreen.y, 'paddle1', { radius: this.table.PADDLE_R, interactive: true });
    const oppScreen = this.toScreen(this.table.W - myStart.x, this.table.H - myStart.y);
    this.paddle2 = new Paddle(this, oppScreen.x, oppScreen.y, 'paddle1', { radius: this.table.PADDLE_R });
    this.localTarget = { ...myStart };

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

    // ---- local paddle: follows the pointer immediately, clamped to my half ----
    this.input.on('drag', (pointer) => {
      if (this.phase === 'over') return;
      const sf = this.gameFrame.scaleFactor;
      const vx = (pointer.x - this.gameFrame.frameX) / sf;
      const vy = (pointer.y - this.gameFrame.frameY) / sf;
      this.setLocalPaddle(vx, vy);
    });

    this.registerListener();

    this.pingTimer = this.time.addEvent({
      delay: PING_INTERVAL_MS,
      loop: true,
      callback: () => Network.sendMessage('ping', Date.now()),
    });
    Network.sendMessage('ping', Date.now());

    // Tell the server this client is ready; it starts the countdown once both are loaded.
    Network.sendMessage('client_loaded', {});

    this.events.once('shutdown', () => this.pingTimer && this.pingTimer.remove());
  }

  /* ───────────────────────── coordinate helpers ───────────────────────── */

  defaultPaddleBounds() {
    const { W, H, WALL, PADDLE_R } = this.table;
    return { minX: WALL + PADDLE_R, maxX: W - WALL - PADDLE_R, minY: H / 2 + PADDLE_R, maxY: H - WALL - PADDLE_R };
  }

  paddleStart() {
    return { x: this.table.W / 2, y: this.paddleBounds.maxY - 14 };
  }

  toScreen(vx, vy) {
    const sf = this.gameFrame.scaleFactor;
    return { x: this.gameFrame.frameX + vx * sf, y: this.gameFrame.frameY + vy * sf };
  }

  setLocalPaddle(vx, vy) {
    const b = this.paddleBounds;
    const x = clamp(vx, b.minX, b.maxX);
    const y = clamp(vy, b.minY, b.maxY);
    this.localTarget = { x, y };
    const s = this.toScreen(x, y);
    this.paddle.setPosition(s.x, s.y);
    this.inputDirty = true;
  }

  /* ───────────────────────── frame loop ───────────────────────── */

  update(time, delta) {
    this.flushInput();
    this.renderRemote();
  }

  flushInput() {
    if (!this.inputDirty || this.phase === 'loading' || this.phase === 'over') return;
    const now = performance.now();
    if (now - this.lastInputSent < INPUT_INTERVAL_MS) return;
    this.lastInputSent = now;
    this.inputDirty = false;
    Network.sendMessage('input', { seq: ++this.inputSeq, x: this.localTarget.x, y: this.localTarget.y });
  }

  /** Interpolate puck + opponent paddle between buffered server snapshots. */
  renderRemote() {
    const s = this.snapshots;
    if (!s.length || this.clockOffset === null) return;

    const renderTime = Date.now() - this.clockOffset - INTERP_DELAY_MS;

    // newest snapshot at or before renderTime
    let k = -1;
    for (let i = s.length - 1; i >= 0; i--) {
      if (s[i].t <= renderTime) { k = i; break; }
    }

    let puck, opp;
    if (k === -1) {
      puck = s[0].puck; opp = s[0].opp;
    } else if (k === s.length - 1) {
      // buffer ran dry: short, capped extrapolation
      const last = s[k];
      const dt = Math.min(renderTime - last.t, MAX_EXTRAPOLATION_MS) / 1000;
      const r = this.table.PUCK_R + this.table.WALL;
      puck = {
        x: clamp(last.puck.x + last.puck.vx * dt, r, this.table.W - r),
        y: clamp(last.puck.y + last.puck.vy * dt, 0, this.table.H),
      };
      opp = { x: last.opp.x, y: last.opp.y };
    } else {
      const a = s[k], b = s[k + 1];
      if (a.e !== b.e) {
        puck = b.puck; opp = b.opp; // teleport (new round): never blend across it
      } else {
        const t = clamp((renderTime - a.t) / (b.t - a.t), 0, 1);
        puck = { x: lerp(a.puck.x, b.puck.x, t), y: lerp(a.puck.y, b.puck.y, t) };
        opp = { x: lerp(a.opp.x, b.opp.x, t), y: lerp(a.opp.y, b.opp.y, t) };
      }
    }

    const ps = this.toScreen(puck.x, puck.y);
    this.puck.setPosition(ps.x, ps.y);
    const os = this.toScreen(opp.x, opp.y);
    this.paddle2.setPosition(os.x, os.y);

    // drop snapshots we will never need again (keep one before k for interpolation)
    if (k > 1) this.snapshots.splice(0, k - 1);
  }

  /* ───────────────────────── network handlers ───────────────────────── */

  registerListener() {
    Network.addMessageListener('game_start', (m) => this.onGameStart(m));
    Network.addMessageListener('game_state', (m) => this.receiveGameState(m));
    Network.addMessageListener('Goal', (m) => this.handleGoal(m));
    Network.addMessageListener('reset', (m) => this.handleReset(m));
    Network.addMessageListener('match_timer', (m) => this.hud.update(m.remaining));
    Network.addMessageListener('pong', (t) => this.onPong(t));
    Network.addMessageListener('game_over', (m) => this.onGameOver(m));
  }

  onGameStart({ countdown, config }) {
    if (config && config.table) {
      this.table = { ...this.table, ...config.table };
      if (config.paddleBounds) this.paddleBounds = config.paddleBounds;
      this.puck.setRadius(this.table.PUCK_R);
      this.paddle.setRadius(this.table.PADDLE_R);
      this.paddle2.setRadius(this.table.PADDLE_R);
    }
    this.phase = 'countdown';
    this.bgMusic.play({ loop: true });

    const steps = Math.round(countdown / 1000);
    for (let i = 0; i < steps; i++) {
      this.time.delayedCall(i * 1000, () => this.infoOverlay.show(String(steps - i), 900));
    }
    this.time.delayedCall(countdown, () => {
      this.infoOverlay.show('Go!', 500);
      this.phase = 'playing';
    });
  }

  receiveGameState(snap) {
    // Track clock offset near its minimum so jitter does not shift the timeline.
    const sample = Date.now() - snap.t;
    if (this.clockOffset === null || sample < this.clockOffset) this.clockOffset = sample;
    else this.clockOffset += (sample - this.clockOffset) * 0.02;

    this.snapshots.push(snap);
    if (this.snapshots.length > SNAPSHOT_BUFFER) this.snapshots.shift();

    if (snap.hits) {
      // play effects when the interpolated view reaches this moment
      this.time.delayedCall(INTERP_DELAY_MS, () => snap.hits.forEach((h) => this.playHit(h)));
    }
  }

  playHit({ k, x, y, s }) {
    this.puckhit.play({ volume: clamp(s / 600, 0.15, 1) });
    const p = this.toScreen(x, y);
    const impact = this.add.sprite(p.x, p.y, 'impactEffect').setScale(k === 'p' ? 0.06 : 0.04).setDepth(2);
    impact.play('impactAnim');
    impact.on('animationcomplete', () => impact.destroy());
  }

  handleGoal({ scorer, scores }) {
    this.phase = 'goal';
    this.bgMusic.setVolume(0.1);
    this.goalSfx.play();
    this.hud.setScores(scores.you, scores.opp);
    this.infoOverlay.show(scorer === 'you' ? 'Goal!' : 'Goal', 2000);
    this.cameras.main.shake(500, 0.005);
    this.tweens.add({ targets: this.puck, alpha: 0, duration: 100, ease: 'Linear' });
  }

  handleReset({ epoch, scores }) {
    this.epoch = epoch;
    this.snapshots.length = 0;           // nothing from before the reset may be rendered
    this.phase = 'playing';
    this.infoOverlay.hide();
    if (scores) this.hud.setScores(scores.you, scores.opp);

    const c = this.toScreen(this.table.W / 2, this.table.H / 2);
    this.puck.setPosition(c.x, c.y);
    this.tweens.add({ targets: this.puck, alpha: 1, duration: 100, ease: 'Linear' });

    const start = this.paddleStart();
    this.setLocalPaddle(start.x, start.y);
    const o = this.toScreen(this.table.W - start.x, this.table.H - start.y);
    this.paddle2.setPosition(o.x, o.y);
    this.bgMusic.setVolume(0.3);
  }

  onPong(sentAt) {
    this.rtt = Date.now() - sentAt;
    if (this.logs.latency) this.logs.latency.textContent = `Ping: ${this.rtt}ms`;
  }

  onGameOver(message) {
    this.phase = 'over';
    this.bgMusic.pause();
    if (this.pingTimer) this.pingTimer.remove();
    let result = this.players[0].name == message.winner ? 'win' : 'lose';
    if (message.winner == 'Draw') result = 'draw';
    this.scene.launch('GameOver', { result, scores: message.scores });
  }

  /* ───────────────────────── misc ───────────────────────── */

  renderPlayer(player, x, y) {
    this.add.text(x, y, player.name, { fontSize: '16px', fill: '#fff' });
  }

  resize() { }
}

export default Game;
